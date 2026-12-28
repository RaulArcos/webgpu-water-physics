import { StructArray } from '../gpu/struct';
import type { LivePerformanceOptions } from '../performance';
import type { FluidSimulation } from '../simulation/fluid-simulation';
import { colliderStructWgsl, MAX_COLLIDERS } from '../simulation/layouts';
import colliderWgsl from '../simulation/shaders/collider.wgsl?raw';
import { subtract, type Vec3 } from '../math/vec3';
import type { ResolvedAppearance } from './appearance';
import { Caustics } from './caustics';
import { parseColor } from './color';
import { FOAM_DOWNSCALE, FOAM_FORMAT, FoamPass } from './foam-pass';
import { FrameLayout } from './layouts';
import type { CameraFrame } from './orbit-camera';
import { createParticleInputs, type ParticleInputs, type SeaInputs } from './particle-inputs';
import { bindResources, createPassPipeline, drawPass, TextureSet, type Draw } from './pipelines';
import { createSeaDraw, endlessReach } from './sea-surface';
import boatWgsl from './shaders/boat.wgsl?raw';
import cameraRayWgsl from './shaders/camera-ray.wgsl?raw';
import compositeWgsl from './shaders/composite.wgsl?raw';
import fullscreenWgsl from './shaders/fullscreen.wgsl?raw';
import mergingWgsl from './shaders/merging.wgsl?raw';
import particleDepthWgsl from './shaders/particle-depth.wgsl?raw';
import particleQuadWgsl from './shaders/particle-quad.wgsl?raw';
import particleThicknessWgsl from './shaders/particle-thickness.wgsl?raw';
import sceneWgsl from './shaders/scene.wgsl?raw';
import smoothDepthWgsl from './shaders/smooth-depth.wgsl?raw';
import surfaceSamplingWgsl from './shaders/surface-sampling.wgsl?raw';

/** Drawn radius relative to the particle spacing. Below about 0.7, gaps show in the surface. */
const PARTICLE_RADIUS = 0.85;
/** Each iteration blurs once horizontally and once vertically. */
const SMOOTHING_ITERATIONS = 3;
/** Thickness is smooth, so half resolution is enough. */
const THICKNESS_DOWNSCALE = 2;
const THICKNESS_RADIUS_SCALE = 1.8;
const TILES_ACROSS = 8;
/** Metres. Stands in for a sea without end. */
const ENDLESS = 1e4;
/** Relative to the tank height. */
const FLOOR_THICKNESS = 0.05;

const SURFACE_FORMAT = 'r32float';
const THICKNESS_FORMAT = 'r16float';
const DEPTH_FORMAT = 'depth32float';

/** The part of the performance options that is about drawing. */
export type RenderPerformance = Required<
  Pick<LivePerformanceOptions, 'surfaceScale' | 'causticsInterval'>
>;

/** Textures and bind groups that depend on the canvas size. */
interface Targets {
  readonly textures: TextureSet;
  readonly surfaceScale: number;
  readonly surface: GPUTextureView;
  readonly scratch: GPUTextureView;
  readonly depth: GPUTextureView;
  readonly thickness: GPUTextureView;
  readonly foam: GPUTextureView;
  readonly foamBindings: GPUBindGroup;
  readonly smoothHorizontal: GPUBindGroup;
  readonly smoothVertical: GPUBindGroup;
  readonly composite: GPUBindGroup;
}

interface Pipelines {
  readonly depth: GPURenderPipeline;
  readonly thickness: GPURenderPipeline;
  readonly smoothHorizontal: GPURenderPipeline;
  readonly smoothVertical: GPURenderPipeline;
  readonly composite: GPURenderPipeline;
}

/**
 * Draws a `FluidSimulation` as a continuous water surface, in screen space.
 *
 * Particles become spheres in a depth image, the image is blurred into one surface, and the final
 * pass shades it with refraction, reflection and absorption. See docs/architecture.md.
 */
export class WaterRenderer {
  readonly #device: GPUDevice;
  readonly #context: GPUCanvasContext;
  readonly #simulation: FluidSimulation;
  readonly #frame = new StructArray(FrameLayout);
  readonly #colors = new Float32Array(MAX_COLLIDERS * 4);
  readonly #frameBuffer: GPUBuffer;
  readonly #colorBuffer: GPUBuffer;
  /** Stands in for the sea when there is none. */
  readonly #noSea: GPUTexture;
  readonly #seaMap: GPUTextureView;
  readonly #sea: Draw | null;
  readonly #sampler: GPUSampler;
  readonly #pipelines: Pipelines;
  readonly #depthBindings: GPUBindGroup;
  readonly #thicknessBindings: GPUBindGroup;
  readonly #caustics: Caustics;
  readonly #foamPass: FoamPass;
  #targets: Targets | null = null;
  #performance: RenderPerformance;
  #framesUntilCaustics = 0;
  /** Where the tank was when the caustics were drawn, which they are attached to. */
  #causticsDrift: Vec3 = [0, 0, 0];
  #defaultColor: ResolvedAppearance['solid'] = [0, 0, 0];

  constructor(
    context: GPUCanvasContext,
    canvasFormat: GPUTextureFormat,
    simulation: FluidSimulation,
    appearance: ResolvedAppearance,
    performance: RenderPerformance,
  ) {
    const { device } = simulation;
    this.#device = device;
    this.#context = context;
    this.#simulation = simulation;
    this.#performance = performance;

    const uniformBuffer = (label: string, size: number) =>
      device.createBuffer({ label, size, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.#frameBuffer = uniformBuffer('frame', FrameLayout.size);
    this.#colorBuffer = uniformBuffer('collider colors', this.#colors.byteLength);
    this.#sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
    this.#setConstants();
    this.setAppearance(appearance);

    this.#noSea = device.createTexture({
      label: 'no sea',
      size: [1, 1],
      format: 'rgba16float',
      usage: GPUTextureUsage.TEXTURE_BINDING,
    });
    this.#seaMap = (simulation.sea?.map ?? this.#noSea).createView();
    const sea: SeaInputs = {
      map: this.#seaMap,
      sampler: this.#sampler,
    };
    const particles = createParticleInputs(simulation, this.#frameBuffer, sea);
    this.#pipelines = createPipelines(device, canvasFormat, particles);
    this.#depthBindings = bindResources(device, this.#pipelines.depth, particles.resources);
    this.#thicknessBindings = bindResources(device, this.#pipelines.thickness, particles.resources);
    this.#sea = createSeaDraw(simulation, this.#frameBuffer, sea, {
      format: SURFACE_FORMAT,
      depthFormat: DEPTH_FORMAT,
      fromAbove: false,
    });
    this.#foamPass = new FoamPass(simulation, this.#frameBuffer, sea);
    const seaFromAbove = createSeaDraw(simulation, this.#frameBuffer, sea, {
      format: SURFACE_FORMAT,
      depthFormat: DEPTH_FORMAT,
      fromAbove: true,
    });
    this.#caustics = new Caustics(
      simulation,
      this.#frameBuffer,
      FrameLayout.wgsl,
      particles,
      sea,
      seaFromAbove,
    );
  }

  set performance(value: RenderPerformance) {
    this.#performance = value;
  }

  /**
   * `camera` counts from `simulation.drift`. `ahead` is the time since the last substep, in substeps.
   */
  render(encoder: GPUCommandEncoder, camera: CameraFrame, ahead: number): void {
    const output = this.#context.getCurrentTexture();
    const targets = this.#resize(output.width, output.height);
    this.#uploadFrame(camera, output, ahead);

    const { particleCount, surface, surfaceIsCurrent, foam, drift } = this.#simulation;
    const visible = surfaceIsCurrent ? surface.buffer : particleCount;
    const hasMoved = drift.some((metres, axis) => metres !== this.#causticsDrift[axis]);
    if (this.#framesUntilCaustics-- <= 0 || hasMoved) {
      this.#causticsDrift = drift;
      this.#framesUntilCaustics = this.#performance.causticsInterval - 1;
      this.#caustics.render(encoder, visible);
    }

    const pipelines = this.#pipelines;
    drawPass(
      encoder,
      { target: targets.surface, depth: targets.depth },
      { pipeline: pipelines.depth, bindings: this.#depthBindings, quads: visible },
      ...(this.#sea ? [this.#sea] : []),
    );
    drawPass(
      encoder,
      { target: targets.thickness },
      { pipeline: pipelines.thickness, bindings: this.#thicknessBindings, quads: particleCount },
    );
    for (let i = 0; i < SMOOTHING_ITERATIONS; i++) {
      drawPass(
        encoder,
        { target: targets.scratch },
        { pipeline: pipelines.smoothHorizontal, bindings: targets.smoothHorizontal },
      );
      drawPass(
        encoder,
        { target: targets.surface },
        { pipeline: pipelines.smoothVertical, bindings: targets.smoothVertical },
      );
    }
    if (foam.enabled) this.#foamPass.render(encoder, targets.foamBindings, targets.foam);
    drawPass(
      encoder,
      { target: output.createView() },
      { pipeline: pipelines.composite, bindings: targets.composite },
    );
  }

  destroy(): void {
    this.#frameBuffer.destroy();
    this.#colorBuffer.destroy();
    this.#noSea.destroy();
    this.#caustics.destroy();
    this.#foamPass.destroy();
    this.#targets?.textures.destroy();
    this.#targets = null;
  }

  setAppearance(appearance: ResolvedAppearance): void {
    const { config } = this.#simulation;
    const { tank, sea } = config;
    const defaultHaze = sea?.isEndless ? endlessReach(config) : 0;
    this.#defaultColor = appearance.solid;
    this.#frame.set(0, {
      floorThickness: appearance.floor ? tank.height * FLOOR_THICKNESS : 0,
      floorColor: appearance.floor ?? [0, 0, 0],
      absorption: appearance.absorption,
      scatter: appearance.scatter,
      background: appearance.background,
      foamAmount: appearance.foam,
      haze: appearance.haze ?? defaultHaze,
      showsSky: appearance.showsSky ? 1 : 0,
    });
  }

  /** Fills in the part of the frame uniforms that never changes. */
  #setConstants(): void {
    const { tank, tankOrigin, cellSize, particleSpacing, sea } = this.#simulation.config;
    const tankMax: Vec3 = [tank.width / 2, tank.height, tank.depth / 2];
    const isEndless = sea?.isEndless ?? false;
    const particleRadius = particleSpacing * PARTICLE_RADIUS;
    this.#frame.set(0, {
      particleRadius,
      cellSize,
      thicknessScale: particleSpacing ** 3 / ((4 / 3) * Math.PI * particleRadius ** 3),
      tankMin: tankOrigin,
      tankMax,
      boundsMin: isEndless ? [-ENDLESS, 0, -ENDLESS] : tankOrigin,
      boundsMax: isEndless ? [ENDLESS, tank.height, ENDLESS] : tankMax,
      // A seabed has no tiles.
      tileSize: isEndless ? 0 : Math.max(tank.width, tank.depth) / TILES_ACROSS,
    });
  }

  #uploadFrame(camera: CameraFrame, output: GPUTexture, ahead: number): void {
    const { coveredArea, drift, config } = this.#simulation;
    const min = subtract(coveredArea.min, drift);
    const max = subtract(coveredArea.max, drift);
    this.#frame.set(0, {
      view: camera.view,
      projection: camera.projection,
      cameraPosition: camera.position,
      cameraForward: camera.forward,
      cameraRight: camera.right,
      cameraUp: camera.up,
      resolution: [output.width, output.height],
      ahead,
      seaDepth: this.#simulation.sea ? this.#simulation.waterDepth : 0,
      usesSurfaceList: this.#simulation.surfaceIsCurrent ? 1 : 0,
      windowMin: [min[0], min[2]],
      windowMax: [max[0], max[2]],
      driftCells: [Math.round(drift[0] / config.cellSize), Math.round(drift[2] / config.cellSize)],
    });
    this.#device.queue.writeBuffer(this.#frameBuffer, 0, this.#frame.data);
    this.#simulation.colliders.slots.forEach((collider, index) => {
      const color = collider?.color ? parseColor(collider.color) : this.#defaultColor;
      this.#colors.set(color, index * 4);
    });
    this.#device.queue.writeBuffer(this.#colorBuffer, 0, this.#colors);
  }

  #resize(width: number, height: number): Targets {
    const current = this.#targets;
    const { surfaceScale } = this.#performance;
    if (
      current?.textures.width === width &&
      current.textures.height === height &&
      current.surfaceScale === surfaceScale
    ) {
      return current;
    }
    current?.textures.destroy();

    const textures = new TextureSet(this.#device, width, height);
    const surface = textures.createView('surface', SURFACE_FORMAT, 1 / surfaceScale);
    const scratch = textures.createView('surface scratch', SURFACE_FORMAT, 1 / surfaceScale);
    const depth = textures.createView('depth', DEPTH_FORMAT, 1 / surfaceScale);
    const thickness = textures.createView('thickness', THICKNESS_FORMAT, THICKNESS_DOWNSCALE);
    const foam = textures.createView('foam', FOAM_FORMAT, FOAM_DOWNSCALE);

    const frame = { buffer: this.#frameBuffer };
    const { smoothHorizontal, smoothVertical, composite } = this.#pipelines;
    this.#targets = {
      textures,
      surfaceScale,
      surface,
      scratch,
      depth,
      thickness,
      foam,
      foamBindings: this.#foamPass.bind(surface),
      smoothHorizontal: bindResources(this.#device, smoothHorizontal, [frame, surface]),
      smoothVertical: bindResources(this.#device, smoothVertical, [frame, scratch]),
      composite: bindResources(this.#device, composite, [
        frame,
        { buffer: this.#simulation.colliders.buffer },
        surface,
        thickness,
        this.#sampler,
        this.#caustics.output,
        { buffer: this.#colorBuffer },
        foam,
        this.#seaMap,
      ]),
    };
    return this.#targets;
  }
}

function createPipelines(
  device: GPUDevice,
  canvasFormat: GPUTextureFormat,
  particles: ParticleInputs,
): Pipelines {
  const quadModules = [...particles.modules, particleQuadWgsl];
  const add: GPUBlendComponent = { srcFactor: 'one', dstFactor: 'one' };
  const smoothing = (directionX: number, directionY: number) =>
    createPassPipeline(device, {
      label: 'smooth depth',
      code: [FrameLayout.wgsl, fullscreenWgsl, smoothDepthWgsl],
      geometry: 'fullscreen',
      target: { format: SURFACE_FORMAT },
      constants: { directionX, directionY },
    });

  return {
    depth: createPassPipeline(device, {
      label: 'particle depth',
      code: [...quadModules, particleDepthWgsl],
      geometry: 'quads',
      target: { format: SURFACE_FORMAT },
      depthFormat: DEPTH_FORMAT,
    }),
    thickness: createPassPipeline(device, {
      label: 'particle thickness',
      code: [...quadModules, particleThicknessWgsl],
      geometry: 'quads',
      target: { format: THICKNESS_FORMAT, blend: { color: add, alpha: add } },
      constants: { radiusScale: THICKNESS_RADIUS_SCALE, drawsHidden: 1 },
    }),
    smoothHorizontal: smoothing(1, 0),
    smoothVertical: smoothing(0, 1),
    composite: createPassPipeline(device, {
      label: 'composite',
      code: [
        FrameLayout.wgsl,
        colliderStructWgsl,
        colliderWgsl,
        fullscreenWgsl,
        cameraRayWgsl,
        surfaceSamplingWgsl,
        boatWgsl,
        sceneWgsl,
        mergingWgsl,
        compositeWgsl,
      ],
      geometry: 'fullscreen',
      target: { format: canvasFormat },
    }),
  };
}

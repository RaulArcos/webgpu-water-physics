import type { Bindings } from '../gpu/pipeline';
import type { Backdrop } from '../extension';
import { StructArray } from '../gpu/struct';
import type { LivePerformanceOptions } from '../performance';
import type { FluidSimulation } from '../simulation/fluid-simulation';
import { colliderStructWgsl, MAX_COLLIDERS } from '../simulation/layouts';
import { machineWgsl } from '../simulation/machinery';
import colliderWgsl from '../simulation/shaders/collider.wgsl?raw';
import { scale, subtract, type Vec3 } from '../math/vec3';
import type { ResolvedAppearance } from './appearance';
import { Caustics } from './caustics';
import { parseColor } from './color';
import { FOAM_DOWNSCALE, FOAM_FORMAT, FoamPass } from './foam-pass';
import { FrameLayout } from './layouts';
import type { CameraFrame } from './orbit-camera';
import { createParticleInputs, type ParticleInputs, type SeaInputs } from './particle-inputs';
import {
  bindResources,
  createPassPipeline,
  drawPass,
  TextureSet,
  type Draw,
  type RenderPipeline,
} from './pipelines';
import { createSeaDraw, endlessReach } from './sea-surface';
import boatWgsl from './shaders/boat.wgsl?raw';
import machineryWgsl from './shaders/machinery.wgsl?raw';
import reflectionsWgsl from './shaders/reflections.wgsl?raw';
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
  Pick<LivePerformanceOptions, 'surfaceScale' | 'causticsInterval' | 'reflections' | 'largestDrop'>
>;

/** Most places in the picture that are looked at for one reflection. */
const REFLECTION_STEPS = 40;

/** One for each of the two pictures of the ripples. */
type CompositeBindings = readonly [Bindings, Bindings];

/** Textures and bind groups that depend on the canvas size. */
interface Targets {
  readonly textures: TextureSet;
  readonly surfaceScale: number;
  readonly backdrop: Backdrop;
  readonly surface: GPUTextureView;
  readonly scratch: GPUTextureView;
  readonly depth: GPUTextureView;
  readonly thickness: GPUTextureView;
  readonly foam: GPUTextureView;
  readonly foamBindings: Bindings;
  /** From `surface` to `scratch`, and then back. */
  readonly smooth: readonly [Draw, Draw];
  readonly smoothQuickly: readonly [Draw, Draw];
  readonly composite: CompositeBindings;
  readonly compositeWithoutSolids: CompositeBindings;
}

interface Pipelines {
  readonly depth: RenderPipeline;
  readonly thickness: RenderPipeline;
  /** Along x and along y. */
  readonly smooth: readonly [RenderPipeline, RenderPipeline];
  readonly smoothQuickly: readonly [RenderPipeline, RenderPipeline];
  readonly composite: RenderPipeline;
  /** Does the same while no solid of this engine is visible, in half the time. */
  readonly compositeWithoutSolids: RenderPipeline;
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
  /** Stands in for the sea and the ripples when there are none. */
  readonly #noTexture: GPUTexture;
  readonly #seaMap: GPUTextureView;
  readonly #sea: Draw | null;
  readonly #sampler: GPUSampler;
  /** Goes on with the other side at the edges. */
  readonly #wrapping: GPUSampler;
  readonly #pipelines: Pipelines;
  readonly #depthBindings: Bindings;
  readonly #thicknessBindings: Bindings;
  readonly #caustics: Caustics;
  readonly #foamPass: FoamPass;
  /** Stands in when there is nothing behind the water but the scene. */
  readonly #emptyTextures: TextureSet;
  readonly #emptyBackdrop: Backdrop;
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
    this.#wrapping = device.createSampler({
      magFilter: 'linear',
      minFilter: 'linear',
      addressModeU: 'repeat',
      addressModeV: 'repeat',
    });
    this.#setConstants();
    this.setAppearance(appearance);

    this.#noTexture = device.createTexture({
      label: 'no texture',
      size: [1, 1],
      format: 'rgba16float',
      usage: GPUTextureUsage.TEXTURE_BINDING,
    });
    this.#seaMap = (simulation.sea?.map ?? this.#noTexture).createView();
    const sea: SeaInputs = {
      map: this.#seaMap,
      sampler: this.#sampler,
    };
    const particles = createParticleInputs(simulation, this.#frameBuffer, sea);
    this.#pipelines = createPipelines(device, canvasFormat, particles, simulation.sea !== null);
    this.#depthBindings = bindResources(device, this.#pipelines.depth, particles.resources);
    this.#thicknessBindings = bindResources(device, this.#pipelines.thickness, particles.resources);
    this.#sea = createSeaDraw(simulation, this.#frameBuffer, sea, {
      format: SURFACE_FORMAT,
      depthFormat: DEPTH_FORMAT,
      fromAbove: false,
    });
    this.#emptyTextures = new TextureSet(device, 1, 1);
    this.#emptyBackdrop = {
      color: this.#emptyTextures.createView('empty backdrop', 'rgba16float'),
      distance: this.#emptyTextures.createView('empty backdrop distance', SURFACE_FORMAT),
    };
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
   * `backdrop` has the size of the canvas and is drawn behind the water.
   */
  render(
    encoder: GPUCommandEncoder,
    camera: CameraFrame,
    ahead: number,
    backdrop = this.#emptyBackdrop,
  ): void {
    const output = this.#context.getCurrentTexture();
    const targets = this.#resize(output.width, output.height, backdrop);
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
      {
        pipeline: pipelines.thickness,
        bindings: this.#thicknessBindings,
        // At sea it only counts for spray, and none of that is hidden.
        quads: this.#sea ? visible : particleCount,
      },
    );
    for (let i = 1; i <= SMOOTHING_ITERATIONS; i++) {
      const isLast = i === SMOOTHING_ITERATIONS;
      const [horizontal, vertical] = isLast ? targets.smooth : targets.smoothQuickly;
      drawPass(encoder, { target: targets.scratch }, horizontal);
      drawPass(encoder, { target: targets.surface }, vertical);
    }
    if (foam.enabled) this.#foamPass.render(encoder, targets.foamBindings, targets.foam);
    const { slots } = this.#simulation.colliders;
    const composite = slots.some((collider) => collider && collider.visible !== false)
      ? 'composite'
      : 'compositeWithoutSolids';
    drawPass(
      encoder,
      { target: output.createView() },
      {
        pipeline: pipelines[composite],
        bindings: targets[composite][this.#simulation.ripples?.current ?? 0],
      },
    );
  }

  destroy(): void {
    this.#frameBuffer.destroy();
    this.#colorBuffer.destroy();
    this.#noTexture.destroy();
    this.#caustics.destroy();
    this.#foamPass.destroy();
    this.#emptyTextures.destroy();
    this.#targets?.textures.destroy();
    this.#targets = null;
  }

  setAppearance(appearance: ResolvedAppearance): void {
    const { config } = this.#simulation;
    const { tank, tankOrigin, sea } = config;
    const [left, , back] = sea?.isEndless ? [-ENDLESS, 0, -ENDLESS] : tankOrigin;
    const defaultHaze = sea?.isEndless ? endlessReach(config) : 0;
    this.#defaultColor = appearance.solid;
    this.#frame.set(0, {
      floorThickness: appearance.floor ? tank.height * FLOOR_THICKNESS : 0,
      boundsMin: [left, -appearance.floorDepth, back],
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
    const { tank, tankOrigin, cellSize, gridSize, particleSpacing, sea } = this.#simulation.config;
    const tankMax: Vec3 = [tank.width / 2, tank.height, tank.depth / 2];
    const isEndless = sea?.isEndless ?? false;
    const particleRadius = particleSpacing * PARTICLE_RADIUS;
    this.#frame.set(0, {
      particleRadius,
      rippleCells: this.#simulation.ripples ? [gridSize[0], gridSize[2]] : [0, 0],
      cellSize,
      thicknessScale: particleSpacing ** 3 / ((4 / 3) * Math.PI * particleRadius ** 3),
      tankMin: tankOrigin,
      tankMax,
      boundsMax: isEndless ? [ENDLESS, tank.height, ENDLESS] : tankMax,
      // A seabed has no tiles.
      tileSize: isEndless ? 0 : Math.max(tank.width, tank.depth) / TILES_ACROSS,
    });
  }

  #uploadFrame(camera: CameraFrame, output: GPUTexture, ahead: number): void {
    const { drawnArea, drift, config, seabed } = this.#simulation;
    const { min, max } = drawnArea;
    const { largestDrop } = this.#performance;
    const radius = config.particleSpacing * PARTICLE_RADIUS;
    const splitReach =
      largestDrop > 0 ? (radius * output.height * camera.projection[5]!) / largestDrop : 0;
    this.#simulation.surface.setViewer(
      scale(subtract(camera.position, config.tankOrigin), 1 / config.cellSize),
      splitReach / config.cellSize,
    );
    this.#frame.set(0, {
      view: camera.view,
      projection: camera.projection,
      cameraPosition: camera.position,
      cameraForward: camera.forward,
      cameraRight: camera.right,
      cameraUp: camera.up,
      resolution: [output.width, output.height],
      ahead,
      splitReach,
      machineCount: this.#simulation.machinery.count,
      reflectionSteps: this.#performance.reflections ? REFLECTION_STEPS : 0,
      seaDepth: this.#simulation.sea ? this.#simulation.waterDepth : 0,
      usesSurfaceList: this.#simulation.surfaceIsCurrent ? 1 : 0,
      windowMin: [min[0] - drift[0], min[1] - drift[2]],
      windowMax: [max[0] - drift[0], max[1] - drift[2]],
      driftCells: [Math.round(drift[0] / config.cellSize), Math.round(drift[2] / config.cellSize)],
      seabedCorner: seabed.pixelAt(
        config.tankOrigin[0] + drift[0],
        config.tankOrigin[2] + drift[2],
      ),
      seabedScale: config.cellSize / seabed.pixel,
    });
    this.#device.queue.writeBuffer(this.#frameBuffer, 0, this.#frame.data);
    this.#simulation.colliders.slots.forEach((collider, index) => {
      const color = collider?.color ? parseColor(collider.color) : this.#defaultColor;
      this.#colors.set(color, index * 4);
      this.#colors[index * 4 + 3] = collider?.visible === false ? 1 : 0;
    });
    this.#device.queue.writeBuffer(this.#colorBuffer, 0, this.#colors);
  }

  #resize(width: number, height: number, backdrop: Backdrop): Targets {
    const current = this.#targets;
    const { surfaceScale } = this.#performance;
    if (
      current?.textures.width === width &&
      current.textures.height === height &&
      current.surfaceScale === surfaceScale &&
      current.backdrop.color === backdrop.color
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
    const { composite, compositeWithoutSolids, smooth, smoothQuickly } = this.#pipelines;
    const smoothing = ([horizontal, vertical]: typeof smooth): readonly [Draw, Draw] => [
      { pipeline: horizontal, bindings: bindResources(this.#device, horizontal, [frame, surface]) },
      { pipeline: vertical, bindings: bindResources(this.#device, vertical, [frame, scratch]) },
    ];
    const { ripples } = this.#simulation;
    const shade = (pipeline: RenderPipeline, turn: 0 | 1) =>
      bindResources(this.#device, pipeline, [
        frame,
        { buffer: this.#simulation.colliders.buffer },
        surface,
        thickness,
        this.#sampler,
        this.#caustics.output,
        { buffer: this.#colorBuffer },
        foam,
        this.#seaMap,
        backdrop.color,
        backdrop.distance,
        { buffer: this.#simulation.machinery.buffer },
        (ripples?.textures[turn] ?? this.#noTexture).createView(),
        this.#wrapping,
      ]);
    this.#targets = {
      textures,
      surfaceScale,
      backdrop,
      surface,
      scratch,
      depth,
      thickness,
      foam,
      foamBindings: this.#foamPass.bind(surface),
      smooth: smoothing(smooth),
      smoothQuickly: smoothing(smoothQuickly),
      composite: [shade(composite, 0), shade(composite, 1)],
      compositeWithoutSolids: [shade(compositeWithoutSolids, 0), shade(compositeWithoutSolids, 1)],
    };
    return this.#targets;
  }
}

function createPipelines(
  device: GPUDevice,
  canvasFormat: GPUTextureFormat,
  particles: ParticleInputs,
  hasSea: boolean,
): Pipelines {
  const quadModules = [...particles.modules, particleQuadWgsl];
  const add: GPUBlendComponent = { srcFactor: 'one', dstFactor: 'one' };
  const smoothing = (directionX: number, directionY: number, isQuick: number) =>
    createPassPipeline(device, {
      label: 'smooth depth',
      code: [FrameLayout.wgsl, fullscreenWgsl, smoothDepthWgsl],
      geometry: 'fullscreen',
      target: { format: SURFACE_FORMAT },
      constants: { directionX, directionY, isQuick },
    });

  const composite = (constants: Record<string, number> = {}) =>
    createPassPipeline(device, {
      label: 'composite',
      code: [
        FrameLayout.wgsl,
        colliderStructWgsl,
        colliderWgsl,
        fullscreenWgsl,
        cameraRayWgsl,
        surfaceSamplingWgsl,
        boatWgsl,
        machineWgsl,
        machineryWgsl,
        sceneWgsl,
        mergingWgsl,
        reflectionsWgsl,
        compositeWgsl,
      ],
      geometry: 'fullscreen',
      target: { format: canvasFormat },
      constants,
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
      // At sea only the spray needs it, and that is never hidden. See `waterBehind`.
      constants: {
        radiusScale: THICKNESS_RADIUS_SCALE,
        drawsHidden: hasSea ? 0 : 1,
        onlySpray: hasSea ? 1 : 0,
      },
    }),
    smooth: [smoothing(1, 0, 0), smoothing(0, 1, 0)],
    smoothQuickly: [smoothing(1, 0, 1), smoothing(0, 1, 1)],
    composite: composite(),
    compositeWithoutSolids: composite({ solidSlots: 0 }),
  };
}

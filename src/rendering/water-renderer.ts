import { StructArray } from '../gpu/struct';
import { PARTICLES_PER_CELL } from '../simulation/config';
import type { FluidSimulation } from '../simulation/fluid-simulation';
import { ColliderLayout, MAX_COLLIDERS, ParticleLayout } from '../simulation/layouts';
import colliderWgsl from '../simulation/shaders/collider.wgsl?raw';
import type { ResolvedAppearance } from './appearance';
import { Caustics } from './caustics';
import { parseColor } from './color';
import { FOAM_DOWNSCALE, FOAM_FORMAT, FoamPass } from './foam-pass';
import { FrameLayout } from './layouts';
import type { CameraFrame } from './orbit-camera';
import { bindResources, createPassPipeline, drawPass, TextureSet } from './pipelines';
import boatWgsl from './shaders/boat.wgsl?raw';
import cameraRayWgsl from './shaders/camera-ray.wgsl?raw';
import compositeWgsl from './shaders/composite.wgsl?raw';
import fullscreenWgsl from './shaders/fullscreen.wgsl?raw';
import particleDepthWgsl from './shaders/particle-depth.wgsl?raw';
import particleQuadWgsl from './shaders/particle-quad.wgsl?raw';
import particleThicknessWgsl from './shaders/particle-thickness.wgsl?raw';
import sceneWgsl from './shaders/scene.wgsl?raw';
import smoothDepthWgsl from './shaders/smooth-depth.wgsl?raw';

/** Drawn radius relative to the particle spacing. Below about 0.7, gaps show in the surface. */
const PARTICLE_RADIUS = 0.85;
/** Each iteration blurs once horizontally and once vertically. */
const SMOOTHING_ITERATIONS = 3;
/** Thickness is smooth, so half resolution is enough. */
const THICKNESS_DOWNSCALE = 2;
const THICKNESS_RADIUS_SCALE = 1.8;
const TILES_ACROSS = 8;
/** Relative to the tank height. */
const FLOOR_THICKNESS = 0.05;

const SURFACE_FORMAT = 'r32float';
const THICKNESS_FORMAT = 'r16float';
const DEPTH_FORMAT = 'depth32float';

/** Textures and bind groups that depend on the canvas size. */
interface Targets {
  readonly textures: TextureSet;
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
  readonly #sampler: GPUSampler;
  readonly #pipelines: Pipelines;
  readonly #depthBindings: GPUBindGroup;
  readonly #thicknessBindings: GPUBindGroup;
  readonly #caustics: Caustics;
  readonly #foamPass: FoamPass;
  #targets: Targets | null = null;
  #defaultColor: ResolvedAppearance['solid'] = [0, 0, 0];

  constructor(
    context: GPUCanvasContext,
    canvasFormat: GPUTextureFormat,
    simulation: FluidSimulation,
    appearance: ResolvedAppearance,
  ) {
    const { device } = simulation;
    this.#device = device;
    this.#context = context;
    this.#simulation = simulation;

    const uniformBuffer = (label: string, size: number) =>
      device.createBuffer({ label, size, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.#frameBuffer = uniformBuffer('frame', FrameLayout.size);
    this.#colorBuffer = uniformBuffer('collider colors', this.#colors.byteLength);
    this.#sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
    this.#setConstants();
    this.setAppearance(appearance);

    const particleModules = [
      ParticleLayout.wgsl,
      `const PARTICLES_PER_CELL = ${PARTICLES_PER_CELL}.0;\n`,
    ];
    this.#pipelines = createPipelines(device, canvasFormat, particleModules);
    const particleInputs = [{ buffer: this.#frameBuffer }, { buffer: simulation.particleBuffer }];
    this.#depthBindings = bindResources(device, this.#pipelines.depth, particleInputs);
    this.#thicknessBindings = bindResources(device, this.#pipelines.thickness, particleInputs);
    this.#foamPass = new FoamPass(simulation, this.#frameBuffer);
    this.#caustics = new Caustics(simulation, this.#frameBuffer, FrameLayout.wgsl, particleModules);
  }

  render(encoder: GPUCommandEncoder, camera: CameraFrame): void {
    const output = this.#context.getCurrentTexture();
    const targets = this.#resize(output.width, output.height);
    this.#uploadFrame(camera, output);
    this.#caustics.render(encoder);

    const pipelines = this.#pipelines;
    const quads = this.#simulation.particleCount;
    drawPass(encoder, {
      pipeline: pipelines.depth,
      bindings: this.#depthBindings,
      target: targets.surface,
      depth: targets.depth,
      quads,
    });
    drawPass(encoder, {
      pipeline: pipelines.thickness,
      bindings: this.#thicknessBindings,
      target: targets.thickness,
      quads,
    });
    for (let i = 0; i < SMOOTHING_ITERATIONS; i++) {
      drawPass(encoder, {
        pipeline: pipelines.smoothHorizontal,
        bindings: targets.smoothHorizontal,
        target: targets.scratch,
      });
      drawPass(encoder, {
        pipeline: pipelines.smoothVertical,
        bindings: targets.smoothVertical,
        target: targets.surface,
      });
    }
    if (this.#simulation.foam.enabled) {
      this.#foamPass.render(encoder, targets.foamBindings, targets.foam);
    }
    drawPass(encoder, {
      pipeline: pipelines.composite,
      bindings: targets.composite,
      target: output.createView(),
    });
  }

  destroy(): void {
    this.#frameBuffer.destroy();
    this.#colorBuffer.destroy();
    this.#caustics.destroy();
    this.#foamPass.destroy();
    this.#targets?.textures.destroy();
    this.#targets = null;
  }

  setAppearance(appearance: ResolvedAppearance): void {
    const { tank } = this.#simulation.config;
    this.#defaultColor = appearance.solid;
    this.#frame.set(0, {
      floorThickness: appearance.floor ? tank.height * FLOOR_THICKNESS : 0,
      floorColor: appearance.floor ?? [0, 0, 0],
      absorption: appearance.absorption,
      scatter: appearance.scatter,
      background: appearance.background,
      foamAmount: appearance.foam,
    });
  }

  /** Fills in the part of the frame uniforms that never changes. */
  #setConstants(): void {
    const { tank, tankOrigin, cellSize, particleSpacing } = this.#simulation.config;
    const particleRadius = particleSpacing * PARTICLE_RADIUS;
    this.#frame.set(0, {
      particleRadius,
      cellSize,
      thicknessScale: particleSpacing ** 3 / ((4 / 3) * Math.PI * particleRadius ** 3),
      tankMin: tankOrigin,
      tankMax: [tank.width / 2, tank.height, tank.depth / 2],
      tileSize: Math.max(tank.width, tank.depth) / TILES_ACROSS,
    });
  }

  #uploadFrame(camera: CameraFrame, output: GPUTexture): void {
    this.#frame.set(0, {
      view: camera.view,
      projection: camera.projection,
      cameraPosition: camera.position,
      cameraForward: camera.forward,
      cameraRight: camera.right,
      cameraUp: camera.up,
      resolution: [output.width, output.height],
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
    if (current?.textures.width === width && current.textures.height === height) return current;
    current?.textures.destroy();

    const textures = new TextureSet(this.#device, width, height);
    const surface = textures.createView('surface', SURFACE_FORMAT);
    const scratch = textures.createView('surface scratch', SURFACE_FORMAT);
    const depth = textures.createView('depth', DEPTH_FORMAT);
    const thickness = textures.createView('thickness', THICKNESS_FORMAT, THICKNESS_DOWNSCALE);
    const foam = textures.createView('foam', FOAM_FORMAT, FOAM_DOWNSCALE);

    const frame = { buffer: this.#frameBuffer };
    const { smoothHorizontal, smoothVertical, composite } = this.#pipelines;
    this.#targets = {
      textures,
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
      ]),
    };
    return this.#targets;
  }
}

function createPipelines(
  device: GPUDevice,
  canvasFormat: GPUTextureFormat,
  particleModules: readonly string[],
): Pipelines {
  const quadModules = [FrameLayout.wgsl, ...particleModules, particleQuadWgsl];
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
      constants: { radiusScale: THICKNESS_RADIUS_SCALE },
    }),
    smoothHorizontal: smoothing(1, 0),
    smoothVertical: smoothing(0, 1),
    composite: createPassPipeline(device, {
      label: 'composite',
      code: [
        FrameLayout.wgsl,
        ColliderLayout.wgsl,
        `const MAX_COLLIDERS = ${MAX_COLLIDERS};\n`,
        colliderWgsl,
        fullscreenWgsl,
        cameraRayWgsl,
        boatWgsl,
        sceneWgsl,
        compositeWgsl,
      ],
      geometry: 'fullscreen',
      target: { format: canvasFormat },
    }),
  };
}

import { WaterError } from './errors';
import { FrameLoop } from './frame-loop';
import { buildOnGpu, requestDevice } from './gpu/device';
import { PointerControls, type InteractionOptions } from './interaction/pointer-controls';
import { createRandom } from './math/random';
import type { Vec3 } from './math/vec3';
import { resolveAppearance, type AppearanceOptions } from './rendering/appearance';
import { OrbitCamera, type CameraOptions } from './rendering/orbit-camera';
import { WaterRenderer } from './rendering/water-renderer';
import type { Collider } from './simulation/collider';
import {
  createSimulationConfig,
  PARTICLES_PER_CELL,
  QUALITY_CELLS,
  type Quality,
  type TankSize,
} from './simulation/config';
import { EmitterFlow, type Emitter } from './simulation/emitter';
import { FixedStepClock } from './simulation/fixed-step-clock';
import { FluidSimulation } from './simulation/fluid-simulation';
import { ParticleLayout } from './simulation/layouts';
import { fillBox, type Box } from './simulation/seeding';

/**
 * Lengths are in metres and time in seconds. The origin is the centre of the tank floor, with Y up.
 */
export interface WaterOptions {
  /** Inner size of the tank. Rounded slightly so the walls fit the simulation grid. */
  tank?: TankSize;
  /**
   * Water at the start: either how full the tank is, from 0 to 1, or a list of boxes. Boxes should
   * not overlap.
   */
  fill?: number | readonly Box[];
  /** Detail of the simulation. Higher settings need a faster GPU. */
  quality?: Quality;
  /**
   * Number of particles in the starting water. Replaces `quality` for finer control. More particles
   * also means a finer grid, so the water shows smaller waves and splashes.
   */
  particles?: number;
  /** m/s² */
  gravity?: Vec3;
  /** Kinematic viscosity in m²/s. Water is 1e-6, honey about 5e-3. */
  viscosity?: number;
  /**
   * Makes the water stream through the tank along +x at this speed in m/s, like in a flow tank.
   * Water that leaves one end comes back at the other. Keep colliders away from the two ends.
   */
  stream?: number;
  /**
   * Most water the tank can ever hold, as a share of its volume. Once emitters reach it, the oldest
   * water is reused.
   */
  maxFill?: number;
  colliders?: Collider[];
  emitters?: Emitter[];
  appearance?: AppearanceOptions;
  camera?: CameraOptions;
  interaction?: InteractionOptions;
  /** Start running right away. */
  autoplay?: boolean;
  /** Canvas pixels per CSS pixel. Lower is faster. */
  pixelRatio?: number;
  /**
   * Lowest frame rate at which the water still moves at its real speed. Below it, the water slows
   * down. A lower value keeps the speed on slow devices, but costs them more frames.
   */
  realTimeFps?: number;
  /** Called if the GPU goes away or refuses a command while running. The water is destroyed. */
  onError?: (error: WaterError) => void;
}

/** `elapsed` is the seconds since the last frame. */
export type FrameCallback = (elapsed: number) => void;

const DEFAULT_TANK: TankSize = { width: 2, height: 1, depth: 1 };
const DEFAULT_FILL = 0.4;
const DEFAULT_MAX_FILL = 0.6;
/** Just under 60, which leaves some room for jitter. */
const DEFAULT_REAL_TIME_FPS = 58;
/** Rendering above 1 on ordinary screens smooths the edges. Above 2 only costs time. */
const PIXEL_RATIO_RANGE = [1.5, 2] as const;

/** Creates a water simulation that draws into `canvas`. Rejects with a `WaterError`. */
export async function createWater(
  canvas: HTMLCanvasElement,
  options: WaterOptions = {},
): Promise<Water> {
  const device = await requestDevice();
  try {
    const water = await buildOnGpu(device, () => new Water(device, canvas, options));
    if (options.autoplay ?? true) water.play();
    return water;
  } catch (error) {
    device.destroy();
    throw error;
  }
}

/** A running simulation. Create one with `createWater`. */
export class Water {
  /** Actual tank size, after rounding. */
  readonly tank: TankSize;
  /** Solids in the water. Add, remove or move them at any time. At most 16 are used. */
  readonly colliders: Collider[];
  /** Taps that pour water. Add, remove or change them at any time. */
  readonly emitters: Emitter[];
  readonly camera: OrbitCamera;

  readonly #device: GPUDevice;
  readonly #canvas: HTMLCanvasElement;
  readonly #context: GPUCanvasContext;
  readonly #simulation: FluidSimulation;
  readonly #renderer: WaterRenderer;
  readonly #clock: FixedStepClock;
  readonly #emitterFlow = new EmitterFlow();
  readonly #controls: PointerControls;
  readonly #loop: FrameLoop;
  readonly #resizeObserver: ResizeObserver;
  readonly #frameCallbacks = new Set<FrameCallback>();
  readonly #fill: readonly Box[];
  readonly #pixelRatio: number;
  #appearance: AppearanceOptions;
  #gravity: Vec3;
  #stream: number | null;
  #time = 0;
  #destroyed = false;

  /** @internal */
  constructor(device: GPUDevice, canvas: HTMLCanvasElement, options: WaterOptions) {
    const { fill = DEFAULT_FILL, gravity = [0, -9.81, 0] } = options;
    if (typeof fill === 'number' && !(fill >= 0 && fill <= 1)) {
      throw new WaterError('invalid-option', 'fill must be between 0 and 1');
    }
    const { realTimeFps = DEFAULT_REAL_TIME_FPS } = options;
    if (!(realTimeFps > 0)) {
      throw new WaterError('invalid-option', 'realTimeFps must be greater than 0');
    }
    const tank = options.tank ?? DEFAULT_TANK;
    const config = createSimulationConfig({
      tank,
      cells: chooseCellCount(options, tank, fill),
      gravity,
      viscosity: options.viscosity ?? 1e-6,
      isLooped: options.stream !== undefined,
      maxFill: options.maxFill ?? Math.max(DEFAULT_MAX_FILL, typeof fill === 'number' ? fill : 0),
    });
    if (config.maxParticles * ParticleLayout.size > device.limits.maxStorageBufferBindingSize) {
      throw new WaterError('invalid-option', 'This GPU cannot hold that many particles');
    }
    this.#appearance = options.appearance ?? {};
    const appearance = resolveAppearance(this.#appearance, config.tank.height);

    const context = canvas.getContext('webgpu');
    if (!context) {
      throw new WaterError('unsupported', 'The canvas already has a different kind of context');
    }
    const format = navigator.gpu.getPreferredCanvasFormat();
    context.configure({ device, format, alphaMode: 'premultiplied' });

    this.#device = device;
    this.#canvas = canvas;
    this.#context = context;
    this.#gravity = gravity;
    this.#stream = options.stream ?? null;
    this.#pixelRatio =
      options.pixelRatio ??
      Math.min(Math.max(devicePixelRatio, PIXEL_RATIO_RANGE[0]), PIXEL_RATIO_RANGE[1]);
    this.tank = config.tank;
    this.colliders = options.colliders ?? [];
    this.emitters = options.emitters ?? [];

    const { width, height, depth } = config.tank;
    const tankMin = config.tankOrigin;
    const tankMax: Vec3 = [width / 2, height, depth / 2];
    this.#fill =
      typeof fill === 'number'
        ? [{ min: tankMin, max: [tankMax[0], height * fill, tankMax[2]] }]
        : fill.map((box) => clampBox(box, tankMin, tankMax));

    this.camera = new OrbitCamera(tankMin, tankMax, options.camera);
    this.#simulation = new FluidSimulation(device, config);
    this.#simulation.foam.enabled = appearance.foam > 0;
    this.#renderer = new WaterRenderer(context, format, this.#simulation, appearance);
    this.#clock = new FixedStepClock(config.timeStep, 1 / realTimeFps);
    this.#controls = new PointerControls(canvas, this.camera, tankMin, tankMax, {
      stir: options.interaction?.stir ?? true,
      orbit: options.interaction?.orbit ?? true,
    });
    this.reset();

    const fail = (error: WaterError) => {
      if (this.#destroyed) return;
      this.destroy();
      options.onError?.(error);
    };
    void device.lost.then((info) => {
      // Destroyed on purpose, for example because `createWater` failed.
      if (info.reason !== 'destroyed') fail(new WaterError('device-lost', info.message));
    });
    // A refused command would come back every frame, with nothing on the screen moving.
    device.addEventListener('uncapturederror', ({ error }) => {
      fail(new WaterError('gpu-error', error.message));
    });

    this.#loop = new FrameLoop(canvas, (elapsed) => this.#advance(elapsed));
    this.#resizeObserver = new ResizeObserver(() => this.#resize());
    this.#resizeObserver.observe(canvas);
  }

  get gravity(): Vec3 {
    return this.#gravity;
  }

  /** Tilt or change gravity while running. Stay close to the starting strength. */
  set gravity(value: Vec3) {
    this.#gravity = value;
  }

  /** Speed of the stream in m/s, or null if the water was created without one. */
  get stream(): number | null {
    return this.#stream;
  }

  set stream(speed: number) {
    if (this.#stream === null) {
      throw new WaterError('invalid-option', 'Pass the stream option to createWater first');
    }
    this.#stream = speed;
  }

  /** Kinematic viscosity in m²/s. Very high values are limited to keep the water stable. */
  set viscosity(value: number) {
    this.#simulation.setViscosity(value);
  }

  /** Changes only the given options. */
  setAppearance(options: AppearanceOptions): void {
    this.#appearance = { ...this.#appearance, ...options };
    const appearance = resolveAppearance(this.#appearance, this.tank.height);
    this.#simulation.foam.enabled = appearance.foam > 0;
    this.#renderer.setAppearance(appearance);
  }

  get particleCount(): number {
    return this.#simulation.particleCount;
  }

  /** Seconds simulated so far. Falls behind the real time when the GPU cannot keep up. */
  get time(): number {
    return this.#time;
  }

  get playing(): boolean {
    return this.#loop.running;
  }

  play(): void {
    if (!this.#destroyed) this.#loop.running = true;
  }

  pause(): void {
    this.#loop.running = false;
  }

  /** Puts the water back to how it started. */
  reset(): void {
    const random = createRandom(1);
    this.#simulation.clear();
    this.#simulation.colliders.reset();
    for (const box of this.#fill) {
      this.#simulation.addParticles(fillBox(box, this.#simulation.config.particleSpacing, random), [
        this.#stream ?? 0,
        0,
        0,
      ]);
    }
  }

  /** Runs `callback` before every frame, for example to move colliders. Returns a stop function. */
  onFrame(callback: FrameCallback): () => void {
    this.#frameCallbacks.add(callback);
    return () => this.#frameCallbacks.delete(callback);
  }

  /** Stops the simulation and frees the GPU memory. */
  destroy(): void {
    if (this.#destroyed) return;
    this.#destroyed = true;
    this.#loop.destroy();
    this.#resizeObserver.disconnect();
    this.#controls.destroy();
    this.#renderer.destroy();
    this.#simulation.destroy();
    this.#context.unconfigure();
    this.#device.destroy();
  }

  #advance(elapsed: number): void {
    for (const callback of this.#frameCallbacks) callback(elapsed);

    const { config } = this.#simulation;
    const substeps = this.#clock.advance(elapsed);
    const simulated = substeps * config.timeStep;
    this.#time += simulated;
    this.#simulation.setGravity(this.#gravity);
    this.#simulation.setStream(this.#stream ?? 0);
    this.#simulation.setStir(this.#controls.stir(elapsed));
    this.#simulation.setColliders(this.colliders, elapsed);
    for (const emitter of this.emitters) {
      const positions = this.#emitterFlow.emit(emitter, simulated, config.particleSpacing);
      this.#simulation.addParticles(positions, emitter.velocity);
    }

    this.#submit((encoder) => {
      this.#simulation.step(encoder, substeps);
      this.#simulation.colliders.recordRead(encoder);
      this.#render(encoder);
    });
    this.#simulation.colliders.finishRead();
  }

  #resize(): void {
    const { clientWidth, clientHeight } = this.#canvas;
    if (clientWidth === 0 || clientHeight === 0) return;
    const limit = this.#device.limits.maxTextureDimension2D;
    this.#canvas.width = Math.min(Math.round(clientWidth * this.#pixelRatio), limit);
    this.#canvas.height = Math.min(Math.round(clientHeight * this.#pixelRatio), limit);
    // Resizing clears the canvas, so draw again even while paused.
    this.#submit((encoder) => this.#render(encoder));
  }

  #render(encoder: GPUCommandEncoder): void {
    const camera = this.camera.frame(this.#canvas.width / this.#canvas.height);
    this.#renderer.render(encoder, camera);
  }

  #submit(record: (encoder: GPUCommandEncoder) => void): void {
    const encoder = this.#device.createCommandEncoder({ label: 'water frame' });
    record(encoder);
    this.#device.queue.submit([encoder.finish()]);
  }
}

function chooseCellCount(
  { quality = 'medium', particles }: WaterOptions,
  tank: TankSize,
  fill: number | readonly Box[],
): number {
  if (particles === undefined) {
    if (!(quality in QUALITY_CELLS)) {
      throw new WaterError('invalid-option', `Unknown quality "${String(quality)}"`);
    }
    return QUALITY_CELLS[quality];
  }
  if (!(particles > 0)) {
    throw new WaterError('invalid-option', 'particles must be greater than 0');
  }
  const share =
    typeof fill === 'number'
      ? fill
      : fill.reduce((sum, { min, max }) => {
          return sum + (max[0] - min[0]) * (max[1] - min[1]) * (max[2] - min[2]);
        }, 0) /
        (tank.width * tank.height * tank.depth);
  if (!(share > 0)) {
    throw new WaterError('invalid-option', 'particles needs some starting water to size the grid');
  }
  return particles / (PARTICLES_PER_CELL * share);
}

function clampBox(box: Box, low: Vec3, high: Vec3): Box {
  const clamp = (p: Vec3): Vec3 => [
    Math.min(Math.max(p[0], low[0]), high[0]),
    Math.min(Math.max(p[1], low[1]), high[1]),
    Math.min(Math.max(p[2], low[2]), high[2]),
  ];
  return { min: clamp(box.min), max: clamp(box.max) };
}

import { WaterError } from './errors';
import type { AttachedExtension, WaterExtension } from './extension';
import { FrameLoop } from './frame-loop';
import { buildOnGpu, requestDevice } from './gpu/device';
import { PointerControls, type InteractionOptions } from './interaction/pointer-controls';
import { createRandom } from './math/random';
import { NO_ROTATION } from './math/quaternion';
import type { Vec3 } from './math/vec3';
import {
  overridePerformance,
  resolvePerformance,
  type LivePerformanceOptions,
  type PerformanceOptions,
  type PerformancePreset,
  type ResolvedPerformance,
} from './performance';
import { resolveAppearance, type AppearanceOptions } from './rendering/appearance';
import { OrbitCamera, type CameraOptions } from './rendering/orbit-camera';
import { ResolutionGovernor } from './rendering/resolution-governor';
import { endlessReach } from './rendering/sea-surface';
import { WaterRenderer } from './rendering/water-renderer';
import { isInBox, isVessel, type Collider } from './simulation/collider';
import {
  createSimulationConfig,
  PARTICLES_PER_CELL,
  QUALITY_CELLS,
  type Quality,
  type TankSize,
  type WindowOptions,
} from './simulation/config';
import { EmitterFlow, type Emitter } from './simulation/emitter';
import { FixedStepClock } from './simulation/fixed-step-clock';
import {
  FluidSimulation,
  sharedColliderWgsl,
  sharedReactionWgsl,
} from './simulation/fluid-simulation';
import { particleBytes, particleFormat } from './simulation/particle-format';
import type { Pose } from './simulation/pose';
import { fillBox, type Box } from './simulation/seeding';
import type { Seabed } from './simulation/seabed';
import type { Swell } from './simulation/swell';

/**
 * The part of the tank that is made of particles. The rest is a flat wave surface, which costs almost
 * nothing. Waves, wakes and foam pass from one to the other, but splashes only happen here.
 */
export interface DetailArea {
  /** Metres along x. */
  width: number;
  /** Metres along z. */
  depth: number;
  /** Middle of the area at the start. Move it with `water.detailCenter`. */
  center?: readonly [x: number, z: number];
  /** Metres over which it blends into the sea around it. */
  edge?: number;
  /**
   * Whether it is drawn as if it moved evenly. With extensions, the particles can only follow in steps of a
   * few cells. Defaults to true.
   */
  smooth?: boolean;
}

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
  /** Other simulations in the same tank, such as sand from webgpu-solids-physics. */
  extensions?: readonly WaterExtension[];
  appearance?: AppearanceOptions;
  /** Speed at the cost of accuracy or sharpness: a preset, or any of the options one by one. */
  performance?: PerformancePreset | PerformanceOptions;
  /**
   * Use particles in only a part of the tank, for example around a boat. `quality` and `particles`
   * are then about that part. Needs `fill` to be a number, and does not work with `stream`.
   */
  detailArea?: DetailArea;
  /**
   * A sea without walls. `tank` is then the part around `detailArea` where waves and wakes are
   * simulated, and it moves along with `water.detailCenter` for as far as you like. Beyond it, only
   * `swell` goes on, up to the horizon. Tilting gravity does nothing here.
   */
  endless?: boolean;
  /** Waves that come from far away. At most 8. Needs a `detailArea`. */
  swell?: readonly Swell[];
  /** Metres from the `detailArea` to where an `endless` sea ends. Defaults to 2.5 times the tank. */
  horizon?: number;
  /** Land in an `endless` sea. The land itself has to come from an extension. */
  seabed?: Seabed;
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
/**
 * Seconds without new foam when the tank starts with still water, or the detail area jumps to some. It
 * settles a little under its own weight at first, which is not the kind of movement that makes foam.
 */
const SETTLE_SECONDS = 1;
/** Width of the edge of a `DetailArea`, relative to its smaller side. */
const DEFAULT_EDGE = 0.18;
/** Extensions may work with blocks of this many cells, which have to stay whole. */
const EXTENSION_BLOCK = 4;

/** Creates a water simulation that draws into `canvas`. Rejects with a `WaterError`. */
export async function createWater(
  canvas: HTMLCanvasElement,
  options: WaterOptions = {},
): Promise<Water> {
  const device = await requestDevice();
  try {
    const water = await buildOnGpu(device, () => new Water(device, canvas, options));
    await water.show();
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
  /** Solids in the water. Add, remove or move them at any time. At most 24 are used. */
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
  readonly #fill: number | readonly Box[];
  readonly #extensions: readonly AttachedExtension[];
  readonly #pixelRatio: number;
  readonly #seabed: Seabed | null;
  readonly #startCenter: readonly [x: number, z: number];
  readonly #governor = new ResolutionGovernor();
  #performance: ResolvedPerformance;
  #detailCenter: readonly [x: number, z: number];
  #swell: readonly Swell[];
  #appearance: AppearanceOptions;
  #gravity: Vec3;
  #stream: number | null;
  #time = 0;
  #pictureTime = 0;
  /** When the water was last put in place. */
  #startTime = 0;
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
    if (options.endless && !options.detailArea) {
      throw new WaterError('invalid-option', 'endless needs a detailArea');
    }
    if (options.seabed && !options.endless) {
      throw new WaterError('invalid-option', 'seabed needs endless');
    }
    if (options.swell?.length && !options.detailArea) {
      throw new WaterError('invalid-option', 'swell needs a detailArea');
    }
    const tank = options.tank ?? DEFAULT_TANK;
    const performance = resolvePerformance(options.performance);
    const window = detailWindow(options, tank, fill);
    const config = createSimulationConfig({
      tank,
      window,
      isEndless: options.endless ?? false,
      smoothWindow: options.detailArea?.smooth,
      horizon: options.horizon,
      windowStep: options.extensions?.length ? EXTENSION_BLOCK : 1,
      cells: chooseCellCount(options, { ...tank, ...window }, fill),
      stepSize: performance.stepSize,
      maxWaterDepth: resolveWaterDepth(performance.maxWaterDepth, tank, fill),
      fillDepth: depthOfFill(tank, fill),
      gravity,
      viscosity: options.viscosity ?? 1e-6,
      isLooped: options.stream !== undefined,
      maxFill: options.maxFill ?? Math.max(DEFAULT_MAX_FILL, typeof fill === 'number' ? fill : 0),
    });
    if (
      particleBytes(
        particleFormat(performance.compactParticles, config.maxParticles, performance.keepSwirls),
      ) > device.limits.maxStorageBufferBindingSize
    ) {
      throw new WaterError('invalid-option', 'This GPU cannot hold that many particles');
    }
    this.#performance = performance;
    this.#startCenter = this.#detailCenter = options.detailArea?.center ?? [0, 0];
    this.#swell = options.swell ?? [];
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
      typeof fill === 'number' ? fill : fill.map((box) => clampBox(box, tankMin, tankMax));

    this.#simulation = new FluidSimulation(device, config, {
      ...performance,
      seabed: options.seabed,
    });
    this.#seabed = options.seabed ?? null;
    this.#simulation.moveWindow(this.#detailCenter);
    // Without walls, there is only the detail area to keep in view.
    const isEndless = config.sea?.isEndless ?? false;
    const view = isEndless ? this.#simulation.coveredArea : { min: tankMin, max: tankMax };
    this.camera = new OrbitCamera(
      view.min,
      view.max,
      options.camera,
      isEndless ? { viewDistance: 2 * endlessReach(config) } : {},
    );
    this.#simulation.foam.enabled = appearance.foam > 0;
    this.#simulation.setFoamSpeed(appearance.foamSpeed);
    this.#renderer = new WaterRenderer(context, format, this.#simulation, appearance, performance);
    this.#applyPerformance();
    const { gridBuffer, reactionBuffer, colliders } = this.#simulation;
    this.#extensions = (options.extensions ?? []).map((extension) =>
      extension.attach({
        device,
        tank: config.tank,
        tankOrigin: config.tankOrigin,
        cellSize: config.cellSize,
        timeStep: config.timeStep,
        gridSize: config.gridSize,
        isLooped: config.isLooped,
        isEndless: config.sea?.isEndless ?? false,
        gravity,
        gridBuffer,
        colliderBuffer: colliders.buffer,
        reactionBuffer,
        colliderWgsl: sharedColliderWgsl,
        reactionWgsl: sharedReactionWgsl,
        seabed: options.seabed
          ? {
              texture: this.#simulation.seabed.texture,
              corner: this.#simulation.seabed.corner,
              pixel: this.#simulation.seabed.pixel,
              changed: () => this.#simulation.noticeSeabed(),
            }
          : null,
      }),
    );
    for (const extension of this.#extensions) {
      this.#simulation.coupled.push((pass) => extension.substep(pass));
    }
    this.#clock = new FixedStepClock(config.timeStep, 1 / realTimeFps);
    const bounds = () => (isEndless ? this.#simulation.coveredArea : view);
    this.#controls = new PointerControls(canvas, this.camera, bounds, {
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
  }

  /**
   * Draws from now on, once the extensions are ready too.
   * @internal
   */
  async show(): Promise<void> {
    await Promise.all(this.#extensions.map(async ({ ready }) => ready));
    this.#resizeObserver.observe(this.#canvas);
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
    this.#simulation.setFoamSpeed(appearance.foamSpeed);
    this.#renderer.setAppearance(appearance);
  }

  /** What is in use, with the options from the preset filled in. */
  get performance(): Readonly<ResolvedPerformance> {
    return this.#performance;
  }

  /** Changes only the given options. */
  setPerformance(options: LivePerformanceOptions): void {
    this.#performance = overridePerformance(this.#performance, options);
    this.#renderer.performance = this.#performance;
    this.#applyPerformance();
  }

  /**
   * Middle of the `detailArea` on the floor. Set it every frame to follow something. `reset` puts it
   * back to where it started.
   */
  get detailCenter(): readonly [x: number, z: number] {
    return this.#detailCenter;
  }

  set detailCenter(center: readonly [x: number, z: number]) {
    this.#detailCenter = center;
    this.#simulation.moveWindow(center);
  }

  get swell(): readonly Swell[] {
    return this.#swell;
  }

  /** Heights can change smoothly. A new length or direction makes the waves jump. */
  set swell(value: readonly Swell[]) {
    this.#swell = value;
  }

  get particleCount(): number {
    return this.#simulation.particleCount;
  }

  /** Seconds simulated so far. Falls behind the real time when the GPU cannot keep up. */
  get time(): number {
    return this.#time;
  }

  /**
   * The simulated second that the next picture shows. In `onFrame`, that is a little after `time`,
   * since the water has yet to move.
   */
  get pictureTime(): number {
    return this.#pictureTime;
  }

  /**
   * Where a solid is in the next picture. The `position` of a floating one comes back from the GPU a few
   * frames late, which makes a camera that follows something fast stutter. This makes up for that.
   */
  poseOf(collider: Collider): Pose {
    const { position, rotation = NO_ROTATION } = collider;
    return this.#simulation.colliders.poseAt(collider, this.#pictureTime) ?? { position, rotation };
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
    this.#startTime = this.#time;
    this.#simulation.clear();
    this.#simulation.setGravity(this.#gravity);
    this.detailCenter = this.#startCenter;
    this.#simulation.colliders.reset();
    if (this.#seabed) this.#simulation.seabed.restore();
    for (const extension of this.#extensions) extension.reset();
    for (const box of this.#startingWater()) {
      const positions = fillBox(box, this.#simulation.config.particleSpacing, random);
      this.#simulation.addParticles(this.#leaveRoom(positions), [this.#stream ?? 0, 0, 0]);
    }
    this.#simulation.leaveHulls();
    // A paused tank is drawn too, so its solids have to be there before the first frame.
    this.#simulation.setColliders(this.colliders, 0);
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
    for (const extension of this.#extensions) extension.destroy();
    this.#simulation.destroy();
    this.#context.unconfigure();
    this.#device.destroy();
  }

  #startingWater(): readonly Box[] {
    if (typeof this.#fill !== 'number') return this.#fill;
    const { min, max } = this.#simulation.coveredArea;
    return [{ min, max: [max[0], this.tank.height * this.#fill, max[2]] }];
  }

  #applyPerformance(): void {
    this.#simulation.sortInterval = this.#performance.sortInterval;
    this.#simulation.findsSurface = this.#performance.skipHiddenParticles;
  }

  /**
   * Drops the positions that are already taken by an extension, or in an open vessel. With a seabed,
   * they are only parked, see move-window.wgsl.
   */
  #leaveRoom(positions: Float32Array): Float32Array {
    const vessels = this.colliders.filter(isVessel);
    const seabed = this.#seabed;
    if (this.#extensions.length === 0 && vessels.length === 0 && !seabed) return positions;
    const isTaken = (x: number, y: number, z: number) =>
      (seabed && y < landAt(seabed, x, z)) ||
      this.#extensions.some((extension) => extension.occupies(x, y, z)) ||
      vessels.some((vessel) => isInBox(vessel, [x, y, z]));
    if (seabed) {
      const level = typeof this.#fill === 'number' ? this.tank.height * this.#fill : 0;
      for (let i = 0; i < positions.length; i += 3) {
        const y = positions[i + 1]!;
        if (!isTaken(positions[i]!, y, positions[i + 2]!)) continue;
        // These come up later as still water, which has to be settled by then.
        const height = y < level ? this.#simulation.settledHeight(y, level) : y;
        positions[i + 1] = -Math.max(height, 1e-3);
      }
      return positions;
    }
    let kept = 0;
    for (let i = 0; i < positions.length; i += 3) {
      const [x, y, z] = [positions[i]!, positions[i + 1]!, positions[i + 2]!];
      if (isTaken(x, y, z)) continue;
      positions.copyWithin(kept, i, i + 3);
      kept += 3;
    }
    return positions.subarray(0, kept);
  }

  #advance(elapsed: number): void {
    this.#pictureTime = this.#time + this.#drawnAfter(elapsed);
    for (const callback of this.#frameCallbacks) callback(elapsed);
    const { targetFps, minPixelRatio } = this.#performance;
    if (this.#governor.update(elapsed, targetFps, minPixelRatio / this.#pixelRatio)) {
      this.#sizeCanvas();
    }

    const { config } = this.#simulation;
    const substeps = this.#clock.advance(elapsed);
    const simulated = substeps * config.timeStep;
    this.#time += simulated;
    this.#simulation.setGravity(this.#gravity);
    this.#simulation.setSwells(this.#swell);
    this.#simulation.setStream(this.#stream ?? 0);
    const stir = this.#controls.stir(elapsed);
    this.#simulation.setStir(stir);
    this.#simulation.setColliders(this.colliders, elapsed);
    for (const emitter of this.emitters) {
      const positions = this.#emitterFlow.emit(emitter, simulated, config.particleSpacing);
      this.#simulation.addParticles(positions, emitter.velocity);
    }

    const { colliders } = this;
    this.#simulation.placeGrid(substeps);
    if (this.#simulation.isJumping) this.#startTime = this.#time;
    const isSettled = this.#time - this.#startTime > SETTLE_SECONDS;
    this.#simulation.foam.spawns = isSettled || typeof this.#fill !== 'number';
    const { gridStart, driftCells } = this.#simulation;
    this.#submit((encoder) => {
      for (const extension of this.#extensions) {
        extension.beginFrame(encoder, {
          elapsed,
          substeps,
          gravity: this.#gravity,
          stir,
          colliders,
          slots: this.#simulation.colliders.slots,
          gridStart,
          driftCells,
        });
      }
      this.#simulation.step(encoder, substeps);
      this.#simulation.colliders.recordRead(encoder);
      this.#render(encoder);
    });
    this.#simulation.colliders.finishRead(this.#time);
  }

  /** Seconds between the last substep so far and what is drawn at the end of this frame. */
  #drawnAfter(elapsed: number): number {
    const due = this.#clock.due(elapsed);
    const { timeStep } = this.#clock;
    return this.#performance.smoothMotion ? due : Math.floor(due / timeStep) * timeStep;
  }

  #resize(): void {
    // Resizing clears the canvas, so draw again even while paused.
    if (this.#sizeCanvas()) this.#submit((encoder) => this.#render(encoder));
  }

  /** Returns whether the canvas is visible at all. */
  #sizeCanvas(): boolean {
    const { clientWidth, clientHeight } = this.#canvas;
    if (clientWidth === 0 || clientHeight === 0) return false;
    const limit = this.#device.limits.maxTextureDimension2D;
    const pixelRatio = this.#pixelRatio * this.#governor.scale;
    this.#canvas.width = Math.min(Math.round(clientWidth * pixelRatio), limit);
    this.#canvas.height = Math.min(Math.round(clientHeight * pixelRatio), limit);
    return true;
  }

  #render(encoder: GPUCommandEncoder): void {
    const { width, height } = this.#canvas;
    const camera = this.camera.frame(width / height, this.#simulation.drift);
    const ahead = this.#performance.smoothMotion ? this.#clock.ahead : 0;
    // There is one backdrop, so only the first extension is drawn.
    const inPlace = this.camera.frame(width / height);
    const backdrop = this.#extensions[0]?.render(encoder, inPlace, { width, height }, ahead);
    this.#renderer.render(encoder, camera, ahead, backdrop);
  }

  #submit(record: (encoder: GPUCommandEncoder) => void): void {
    const encoder = this.#device.createCommandEncoder({ label: 'water frame' });
    record(encoder);
    this.#device.queue.submit([encoder.finish()]);
  }
}

function detailWindow(
  { detailArea, stream, extensions, endless }: WaterOptions,
  tank: TankSize,
  fill: number | readonly Box[],
): WindowOptions | undefined {
  if (!detailArea) return undefined;
  if (typeof fill !== 'number') {
    throw new WaterError('invalid-option', 'detailArea needs fill to be a number');
  }
  if (extensions?.length && !endless) {
    throw new WaterError(
      'invalid-option',
      'detailArea only works with extensions if it is endless',
    );
  }
  if (stream !== undefined) {
    throw new WaterError('invalid-option', 'detailArea does not work with stream');
  }
  const { width, depth, edge = DEFAULT_EDGE * Math.min(width, depth) } = detailArea;
  return {
    width: Math.min(width, tank.width),
    depth: Math.min(depth, tank.depth),
    edge,
  };
}

function landAt(seabed: Seabed, x: number, z: number): number {
  const isInside = Math.abs(x) < seabed.width / 2 && Math.abs(z) < seabed.depth / 2;
  return isInside ? seabed.height(x, z) : 0;
}

function resolveWaterDepth(
  depth: PerformanceOptions['maxWaterDepth'],
  tank: TankSize,
  fill: number | readonly Box[],
): number | undefined {
  if (depth === 'water') return depthOfFill(tank, fill);
  return depth === 'tank' ? undefined : depth;
}

/** Without any water at the start, there is nothing to go by. */
function depthOfFill(tank: TankSize, fill: number | readonly Box[]): number | undefined {
  const deepest =
    typeof fill === 'number' ? tank.height * fill : Math.max(...fill.map(({ max }) => max[1]));
  return deepest > 0 ? deepest : undefined;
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

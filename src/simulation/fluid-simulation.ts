import { StructArray } from '../gpu/struct';
import { add, scale, subtract, type Vec3 } from '../math/vec3';
import type { Collider } from './collider';
import { ColliderSet } from './collider-set';
import { PARTICLES_PER_CELL, squashedDepth, worldToGrid, type SimulationConfig } from './config';
import { Drift, wrapOffset, type CellOffset } from './drift';
import { Foam } from './foam';
import { colliderStructWgsl, MAX_COLLIDERS, SimulationParams, storeColliderWgsl } from './layouts';
import { particleBytes, particleFormat, ROW_BYTES, type ParticleFormat } from './particle-format';
import { Machinery } from './machinery';
import { Ripples } from './ripples';
import { ParticleSorter } from './particle-sorter';
import { Sea } from './sea';
import { SeabedMap, type Seabed } from './seabed';
import accumulatorWgsl from './shaders/accumulator.wgsl?raw';
import calmWgsl from './shaders/calm.wgsl?raw';
import colliderWgsl from './shaders/collider.wgsl?raw';
import gridToParticlesWgsl from './shaders/grid-to-particles.wgsl?raw';
import kernelWgsl from './shaders/kernel.wgsl?raw';
import moveCollidersWgsl from './shaders/move-colliders.wgsl?raw';
import noCalmWgsl from './shaders/no-calm.wgsl?raw';
import particlesToGridWgsl from './shaders/particles-to-grid.wgsl?raw';
import reactWgsl from './shaders/react.wgsl?raw';
import reactionWgsl from './shaders/reaction.wgsl?raw';
import recycleParticlesWgsl from './shaders/recycle-particles.wgsl?raw';
import seaWgsl from './shaders/sea.wgsl?raw';
import stirWgsl from './shaders/stir.wgsl?raw';
import updateGridWgsl from './shaders/update-grid.wgsl?raw';
import windowWgsl from './shaders/window.wgsl?raw';
import { bindStage, createStage, createStagePipeline, runStage, type Stage } from './stage';
import { SurfaceParticles } from './surface-particles';
import { packSwells, type Swell } from './swell';
import { placeWindow, windowSlack, type GridWindow } from './window';

/** Moves the water around a ray, like dragging a stick through it. World units. */
export interface Stir {
  readonly origin: Vec3;
  /** Unit length. */
  readonly direction: Vec3;
  readonly velocity: Vec3;
  readonly radius: number;
}

/** Memory and speed. Only `keepSwirls` changes what the water does by more than rounding. */
export interface SolverOptions {
  readonly compactParticles?: boolean;
  readonly keepSwirls?: boolean;
  /** Most foam particles. */
  readonly maxFoam?: number;
  readonly liveFoamOnly?: boolean;
  /** Texels of ripples per cell along each side. Defaults to 0, which is none. */
  readonly rippleDetail?: number;
  /** Land in the sea. Needs one that is endless. */
  readonly seabed?: Seabed;
}

/** Where the window goes in the next step. */
interface Move {
  readonly previous: GridWindow;
  readonly shift: CellOffset;
}

/** More than this is hard to see and only costs time. */
const DEFAULT_MAX_FOAM = 2 ** 18;
/** WGSL that other solvers need to work with the colliders and to push the floating ones. */
export const sharedColliderWgsl = colliderStructWgsl + colliderWgsl;
export const sharedReactionWgsl = reactionWgsl;

const ACCUMULATOR_CELL_BYTES = 16;
const GRID_CELL_BYTES = 16;
const REACTION_BYTES = 24;

/** Seconds for stirred water to catch up with the pointer. */
const STIR_RESPONSE_SECONDS = 0.02;

/** Seconds for water at the seam of a looped tank to take on the speed of the stream. */
const STREAM_RESPONSE_SECONDS = 0.08;
/** Share of the tank on each side of the seam where that happens. */
const STREAM_REACH = 0.12;

/** Explicit viscosity is unstable above roughly 1/6, in cells² per substep. */
const MAX_VISCOSITY = 0.15;

/**
 * MLS-MPM fluid solver. Knows nothing about rendering or the DOM.
 *
 * Each substep runs four compute stages: particles to grid, grid update, collider motion, and grid
 * to particles. Boats with an engine add a fifth, see machinery.ts.
 * With a sea, the grid is only a window that can move through the tank. If that sea is endless, the
 * tank itself moves too.
 * Positions on the GPU are in grid cells, counted from the corner of the tank. See docs/architecture.md.
 */
export class FluidSimulation {
  readonly particleBuffer: GPUBuffer;
  readonly colliders: ColliderSet;
  readonly foam: Foam;
  readonly ripples: Ripples | null;
  /** How particles are stored in `particleBuffer`. */
  readonly format: ParticleFormat;
  readonly surface: SurfaceParticles;
  /** Null if the grid covers the whole tank. */
  readonly sea: Sea | null;
  /** Frames between sorting the particles. 0 is never. */
  sortInterval = 0;
  /** Whether to keep `surface` up to date. */
  findsSurface = false;
  /** Velocity in xyz and mass in w, for each cell. */
  readonly gridBuffer: GPUBuffer;
  readonly reactionBuffer: GPUBuffer;
  /** Other solvers on the same grid. Each runs once per substep, before the particles move. */
  readonly coupled: ((pass: GPUComputePassEncoder) => void)[] = [];

  readonly #params = new StructArray(SimulationParams);
  readonly #paramsBuffer: GPUBuffer;
  readonly #accumulatorBuffer: GPUBuffer;
  readonly #cellCount: number;
  readonly #particlesToGrid: Stage;
  readonly #updateGrid: Stage;
  readonly #moveColliders: Stage;
  readonly #gridToParticles: Stage;
  /** Propellers and fins of the colliders. */
  readonly machinery: Machinery;
  #recyclePipeline: Stage['pipeline'] | null = null;
  #particleCount = 0;
  #isFresh = false;
  #nextParticle = 0;
  /** Downwards, in cells per substep². */
  #weight = 0;
  #sorter: ParticleSorter | null = null;
  #framesUntilSort = 0;
  /** Whether particles are no longer in the order in which they were added. */
  #isSorted = false;
  /** Whether `surface` was made for the current particles. */
  #surfaceIsCurrent = false;
  /** Where the grid is, and the point that it follows. The point is in world units. */
  #window: GridWindow;
  #windowCenter: readonly [x: number, z: number] = [0, 0];
  /** Null if the tank stays in place. */
  readonly #drift: Drift | null;
  /** Cells that the tank has moved from where it started. */
  #driftCells: CellOffset = [0, 0];
  /** Worked out ahead of the step that carries it out. */
  #move: Move | null = null;
  /** All open sea unless there is land. */
  readonly seabed: SeabedMap;
  readonly #hasSeabed: boolean;
  #swells: readonly Swell[] = [];
  #stir: Stir | null = null;
  /** Seconds. */
  #time = 0;
  #frame = 0;

  constructor(
    readonly device: GPUDevice,
    readonly config: SimulationConfig,
    options: SolverOptions = {},
  ) {
    const { gridSize, maxParticles } = config;
    this.format = particleFormat(
      options.compactParticles ?? false,
      maxParticles,
      options.keepSwirls ?? false,
    );
    this.#window = placeWindow(config, this.#windowCenter);
    this.#hasSeabed = options.seabed !== undefined;
    this.seabed = new SeabedMap(device, options.seabed ?? null);
    this.#cellCount = gridSize[0] * gridSize[1] * gridSize[2];

    const createBuffer = (label: string, size: number, usage: GPUBufferUsageFlags) =>
      device.createBuffer({ label, size, usage });
    const { STORAGE, UNIFORM, COPY_DST, COPY_SRC } = GPUBufferUsage;
    this.particleBuffer = createBuffer(
      'particles',
      particleBytes(this.format),
      STORAGE | COPY_DST | COPY_SRC,
    );
    this.#accumulatorBuffer = createBuffer(
      'grid accumulator',
      this.#cellCount * ACCUMULATOR_CELL_BYTES,
      STORAGE,
    );
    this.gridBuffer = createBuffer('grid', this.#cellCount * GRID_CELL_BYTES, STORAGE);
    this.#paramsBuffer = createBuffer(
      'simulation params',
      SimulationParams.size,
      UNIFORM | COPY_DST,
    );
    this.reactionBuffer = createBuffer(
      'collider reactions',
      MAX_COLLIDERS * REACTION_BYTES,
      STORAGE,
    );
    this.colliders = new ColliderSet(device, config);

    this.#params.set(0, {
      gridSize,
      restDensity: PARTICLES_PER_CELL,
      stiffness: config.stiffness,
      timeStep: config.timeStep,
      cellSize: config.cellSize,
      densityCorrection: config.densityCorrection,
      isLooped: config.isLooped ? 1 : 0,
      streamStrength: 1 - Math.exp(-config.timeStep / STREAM_RESPONSE_SECONDS),
      streamReach: gridSize[0] * STREAM_REACH,
      hasSea: config.sea ? 1 : 0,
      worldSize: config.worldSize,
      edgeWidth: config.sea?.edgeWidth ?? 2,
      isEndless: config.sea?.isEndless ? 1 : 0,
      hasSeabed: this.#hasSeabed ? 1 : 0,
      seabedScale: config.cellSize / this.seabed.pixel,
    });

    this.setViscosity(config.viscosity);
    this.setFoamSpeed(1);

    const sources = {
      params: this.#paramsBuffer,
      particles: this.particleBuffer,
      format: this.format,
      grid: this.gridBuffer,
      colliders: this.colliders.buffer,
    };
    this.sea =
      config.sea &&
      new Sea(device, config, {
        ...sources,
        seabed: this.seabed.texture,
        hasSeabed: this.#hasSeabed,
      });

    const colliderModule = [colliderStructWgsl, colliderWgsl];
    this.#particlesToGrid = createStage(
      device,
      'particles to grid',
      [windowWgsl, this.format.wgsl, kernelWgsl, accumulatorWgsl, particlesToGridWgsl],
      [this.#paramsBuffer, this.particleBuffer, this.#accumulatorBuffer],
    );
    this.#updateGrid = createStage(
      device,
      'update grid',
      [
        ...colliderModule,
        windowWgsl,
        stirWgsl,
        accumulatorWgsl,
        reactionWgsl,
        reactWgsl,
        ...(this.sea ? [seaWgsl, calmWgsl] : [noCalmWgsl]),
        updateGridWgsl,
      ],
      [
        this.#paramsBuffer,
        this.#accumulatorBuffer,
        this.gridBuffer,
        this.colliders.buffer,
        this.reactionBuffer,
        ...(this.sea ? [this.sea.columns] : []),
      ],
    );
    this.#moveColliders = createStage(
      device,
      'move colliders',
      [...colliderModule, windowWgsl, storeColliderWgsl, reactionWgsl, moveCollidersWgsl],
      [this.#paramsBuffer, this.colliders.buffer, this.reactionBuffer],
    );
    this.#gridToParticles = createStage(
      device,
      'grid to particles',
      [
        ...colliderModule,
        windowWgsl,
        this.format.wgsl,
        this.format.storeWgsl,
        kernelWgsl,
        gridToParticlesWgsl,
      ],
      [this.#paramsBuffer, this.particleBuffer, this.gridBuffer, this.colliders.buffer],
    );
    this.machinery = new Machinery(device, config, sources);
    this.foam = new Foam(device, {
      ...sources,
      sea: this.sea,
      capacity: Math.min(options.maxFoam ?? DEFAULT_MAX_FOAM, maxParticles),
      liveOnly: options.liveFoamOnly ?? true,
    });
    const detail = options.rippleDetail ?? 0;
    this.ripples = detail > 0 ? new Ripples(device, config, { ...sources, detail }) : null;
    this.surface = new SurfaceParticles(device, { ...sources, maxParticles });
    this.#drift =
      this.sea && config.sea?.isEndless
        ? new Drift(device, config, { ...sources, foam: this.foam.buffer, sea: this.sea })
        : null;
  }

  get particleCount(): number {
    return this.#particleCount;
  }

  /** Whether `surface` lists all the particles that can be seen right now. */
  get surfaceIsCurrent(): boolean {
    return this.#surfaceIsCurrent;
  }

  /** The part of the tank floor that has particles above it. World units. */
  get coveredArea(): { readonly min: Vec3; readonly max: Vec3 } {
    const { cellSize, gridSize } = this.config;
    const min = add(this.#corner, scale(this.#window.origin, cellSize));
    return { min, max: add(min, scale(gridSize, cellSize)) };
  }

  /** The same as it is drawn: a little smaller, but it moves without steps. As x and z. */
  get drawnArea(): {
    readonly min: readonly [number, number];
    readonly max: readonly [number, number];
  } {
    const { cellSize, gridSize } = this.config;
    const slack = windowSlack(this.config);
    const [x, z] = this.#window.smoothOrigin;
    const corner = this.#corner;
    const min = [corner[0] + (x + slack) * cellSize, corner[2] + (z + slack) * cellSize] as const;
    return {
      min,
      max: [
        min[0] + (gridSize[0] - 2 * slack) * cellSize,
        min[1] + (gridSize[2] - 2 * slack) * cellSize,
      ],
    };
  }

  /**
   * How far the tank has moved from where it started, in metres. Always zero unless the sea is endless.
   * Positions on the GPU do not include it.
   */
  get drift(): Vec3 {
    const [x, z] = this.#driftCells;
    return [x * this.config.cellSize, 0, z * this.config.cellSize];
  }

  /** The lowest cell of the grid along x and z, counted from where the corner of the tank started. */
  get gridStart(): CellOffset {
    const { origin } = this.#window;
    return [origin[0] + this.#driftCells[0], origin[2] + this.#driftCells[1]];
  }

  /** `drift` in cells. */
  get driftCells(): CellOffset {
    return this.#driftCells;
  }

  /** Where the corner of the tank is now. */
  get #corner(): Vec3 {
    return add(this.config.tankOrigin, this.drift);
  }

  /** Depth of the water at rest in metres, if it were spread evenly over the grid. */
  get waterDepth(): number {
    return squashedDepth(this.config, this.#unsquashedDepth, this.#weight) * this.config.cellSize;
  }

  /**
   * Where water ends up that was poured in at `height`, in a sea `depth` deep. It sinks a little under the
   * weight of what is above it. All in metres.
   */
  settledHeight(height: number, depth: number): number {
    const { cellSize } = this.config;
    const squashed = (metres: number) =>
      squashedDepth(this.config, metres / cellSize, this.#weight) * cellSize;
    return squashed(depth) - squashed(Math.max(depth - height, 0));
  }

  /** In cells. */
  get #unsquashedDepth(): number {
    const { gridSize } = this.config;
    return this.#particleCount / (PARTICLES_PER_CELL * gridSize[0] * gridSize[2]);
  }

  /** Moves the grid to another part of the sea, as close to a point of the tank floor as it can. */
  moveWindow(center: readonly [x: number, z: number]): void {
    this.#windowCenter = center;
    // With particles, this has to wait for the next step, which moves them along.
    if (this.#particleCount > 0) return;
    if (this.#placeWindow().some((cells) => cells !== 0)) this.colliders.jump(this.drift);
    this.sea?.markBedsOld();
  }

  /** Call when the picture of the seabed has changed. */
  noticeSeabed(): void {
    this.sea?.noticeSeabed();
  }

  /** Waves that cross the whole sea. Only has an effect if there is one. */
  setSwells(swells: readonly Swell[]): void {
    this.#swells = swells;
  }

  /** Call after filling the tank. With a sea, the next step takes the water out of all solids. */
  leaveHulls(): void {
    this.#isFresh = true;
  }

  /** Adds water at packed xyz world positions. Once full, the oldest particles are reused. */
  addParticles(positions: Float32Array, velocity: Vec3 = [0, 0, 0]): void {
    const { maxParticles } = this.config;
    const count = Math.min(positions.length / 3, maxParticles);
    if (count === 0) return;

    const data = this.#packParticles(positions, count, velocity);
    if (this.#isSorted && this.#particleCount === maxParticles) {
      this.#recycleParticles(data, count);
    } else {
      this.#writeParticles(data, count);
    }
    this.#nextParticle = (this.#nextParticle + count) % maxParticles;
    this.#particleCount = Math.min(this.#particleCount + count, maxParticles);
    this.#surfaceIsCurrent = false;
  }

  clear(): void {
    this.#move = null;
    this.#particleCount = 0;
    this.#nextParticle = 0;
    this.#isSorted = false;
    this.#framesUntilSort = 0;
    this.#surfaceIsCurrent = false;
    this.foam.clear();
    this.ripples?.clear();
    this.sea?.clear();
  }

  setGravity(gravity: Vec3): void {
    const { timeStep, cellSize } = this.config;
    const [x, y, z] = scale(gravity, timeStep ** 2 / cellSize);
    this.#weight = -y;
    if (this.#drift) {
      // Nor does an endless sea have anywhere to flow to.
      this.#params.set(0, { gravity: [0, y, 0] });
      return;
    }
    // The window has no walls that water could pile up against, so only the sea feels a tilt.
    this.#params.set(0, this.sea ? { gravity: [0, y, 0], tilt: [x, z] } : { gravity: [x, y, z] });
  }

  /** Kinematic viscosity in m²/s. */
  setViscosity(viscosity: number): void {
    const { timeStep, cellSize } = this.config;
    const solverViscosity = (viscosity * timeStep) / cellSize ** 2;
    this.#params.set(0, { viscosity: Math.min(solverViscosity, MAX_VISCOSITY) });
  }

  /** Speed of the water along +x in m/s. Only has an effect in a looped tank. */
  setStream(speed: number): void {
    this.#params.set(0, { streamSpeed: this.#toSolverVelocity([speed, 0, 0])[0] });
  }

  /** How much faster than usual water has to be to foam. */
  setFoamSpeed(factor: number): void {
    this.#params.set(0, { foamSpeed: factor });
  }

  setStir(stir: Stir | null): void {
    this.#stir = stir;
  }

  /** Has to wait until it is known where the tank is. */
  #uploadStir(): void {
    const stir = this.#stir;
    if (!stir) {
      this.#params.set(0, { stirStrength: 0 });
      return;
    }
    this.#params.set(0, {
      stirOrigin: worldToGrid(this.config, subtract(stir.origin, this.drift)),
      stirDirection: stir.direction,
      stirRadius: stir.radius / this.config.cellSize,
      stirVelocity: this.#toSolverVelocity(stir.velocity),
      stirStrength: 1 - Math.exp(-this.config.timeStep / STIR_RESPONSE_SECONDS),
    });
  }

  /** Call once per frame. `elapsed` is used to work out how fast each collider is moving. */
  setColliders(colliders: readonly Collider[], elapsed: number): void {
    this.colliders.update(colliders, elapsed);
    this.machinery.update(this.colliders.slots, elapsed);
  }

  /** Decides where the grid will be in the next `step`, for those who have to know it before that. */
  placeGrid(substeps: number): void {
    if (this.#move || !this.#isStepping(substeps)) return;
    const previous = this.#window;
    this.#move = { previous, shift: this.#placeWindow() };
  }

  /** Whether the next `step` takes the grid somewhere else at once, after `placeGrid`. */
  get isJumping(): boolean {
    const { sea } = this.config;
    if (!sea || !this.#move) return false;
    const { previous, shift } = this.#move;
    const { origin } = this.#window;
    const alongX = Math.abs(origin[0] + shift[0] - previous.origin[0]);
    const alongZ = Math.abs(origin[2] + shift[1] - previous.origin[2]);
    return Math.max(alongX, alongZ) > sea.edgeWidth;
  }

  #isStepping(substeps: number): boolean {
    return substeps > 0 && (this.#particleCount > 0 || this.coupled.length > 0);
  }

  /**
   * Records `substeps` steps of `config.timeStep` seconds each. Foam moves once per call, so call this
   * once per frame.
   */
  step(encoder: GPUCommandEncoder, substeps: number): void {
    const hasWater = this.#particleCount > 0;
    if (!this.#isStepping(substeps)) return;
    this.placeGrid(substeps);
    const { previous, shift } = this.#move!;
    this.#move = null;
    const [shiftX, shiftZ] = shift;
    const hasShifted = shiftX !== 0 || shiftZ !== 0;
    const previousOrigin = subtract(previous.origin, [shiftX, 0, shiftZ]);
    const gridOffset = wrapOffset(this.#driftCells, this.config.gridSize);
    if (hasShifted) {
      this.colliders.drift = this.drift;
      this.sea?.markBedsOld();
    }
    this.#uploadStir();
    this.#uploadSwells(substeps);
    const slack = windowSlack(this.config);
    this.#params.set(0, {
      particleCount: this.#particleCount,
      substeps,
      frame: this.#frame++,
      waterDepth: this.waterDepth / this.config.cellSize,
      unsquashedDepth: this.#unsquashedDepth,
      windowOrigin: this.#window.origin,
      openSides: this.#window.openSides,
      previousOrigin,
      previousOpenSides: previous.openSides,
      drawnOrigin: this.#window.smoothOrigin.map((cell) => cell + slack),
      drawnInset: slack,
      isFresh: this.#isFresh ? 1 : 0,
      shift: [shiftX, 0, shiftZ],
      gridOffset: [gridOffset[0], 0, gridOffset[1]],
      colliderCount: this.colliders.count,
      machineCount: this.machinery.count,
      seaOffset: wrapOffset(this.#driftCells, this.config.worldSize),
      seabedCorner: this.seabed.pixelAt(this.#corner[0], this.#corner[2]),
    });
    this.device.queue.writeBuffer(this.#paramsBuffer, 0, this.#params.data);

    if (hasShifted) {
      const pass = encoder.beginComputePass({ label: 'drift' });
      this.#drift?.record(pass, this.#particleCount);
      pass.end();
    }
    this.#sort(encoder);

    const hasMoved = this.#window.origin.some((cell, axis) => cell !== previousOrigin[axis]);
    if (hasMoved) this.sea?.expectArrivals(encoder);

    const pass = encoder.beginComputePass({ label: 'fluid simulation' });
    this.sea?.prepare(pass);
    if (hasMoved) {
      this.sea?.moveWindow(pass, this.#particleCount);
    } else if (this.#isFresh) {
      this.sea?.leaveHulls(pass, this.#particleCount);
    }
    this.#isFresh = false;
    for (let i = 0; i < substeps; i++) {
      if (hasWater) runStage(pass, this.#particlesToGrid, this.#particleCount);
      runStage(pass, this.#updateGrid, this.#cellCount);
      this.machinery.step(pass);
      for (const substep of this.coupled) substep(pass);
      runStage(pass, this.#moveColliders);
      this.sea?.substep(pass);
      if (hasWater) runStage(pass, this.#gridToParticles, this.#particleCount);
    }
    if (hasWater) {
      this.foam.step(pass, this.#particleCount);
      this.ripples?.step(pass);
    }
    this.sea?.finish(pass, this.#particleCount);
    if (this.findsSurface && hasWater) {
      this.surface.reset();
      this.surface.step(pass, this.#particleCount);
    }
    this.#surfaceIsCurrent = this.findsSurface && hasWater;
    pass.end();
  }

  destroy(): void {
    this.particleBuffer.destroy();
    this.#accumulatorBuffer.destroy();
    this.gridBuffer.destroy();
    this.#paramsBuffer.destroy();
    this.reactionBuffer.destroy();
    this.colliders.destroy();
    this.machinery.destroy();
    this.foam.destroy();
    this.ripples?.destroy();
    this.surface.destroy();
    this.sea?.destroy();
    this.seabed.destroy();
    this.#sorter?.destroy();
  }

  /** Moves the window to the point that it follows. Returns the cells that the tank moved for that. */
  #placeWindow(): CellOffset {
    const { cellSize } = this.config;
    const local = (): readonly [x: number, z: number] => [
      this.#windowCenter[0] - this.#driftCells[0] * cellSize,
      this.#windowCenter[1] - this.#driftCells[1] * cellSize,
    ];
    const shift = this.#drift?.shiftTowards(local()) ?? [0, 0];
    this.#driftCells = [this.#driftCells[0] + shift[0], this.#driftCells[1] + shift[1]];
    this.#window = placeWindow(this.config, local());
    return shift;
  }

  /** Works them out for the end of this frame, which is when they are drawn. */
  #uploadSwells(substeps: number): void {
    const { timeStep, cellSize } = this.config;
    this.#time += substeps * timeStep;
    if (!this.sea) return;
    const data = packSwells(this.#swells, this.config, {
      time: this.#time,
      corner: this.#corner,
      depth: this.waterDepth,
      gravity: (this.#weight * cellSize) / timeStep ** 2,
    });
    this.device.queue.writeBuffer(this.sea.swells, 0, data);
  }

  #sort(encoder: GPUCommandEncoder): void {
    if (this.sortInterval <= 0) return;
    if (this.#framesUntilSort-- > 0) return;
    this.#framesUntilSort = this.sortInterval - 1;
    this.#sorter ??= new ParticleSorter(this.device, {
      params: this.#paramsBuffer,
      particles: this.particleBuffer,
      format: this.format,
      gridSize: this.config.gridSize,
    });
    this.#sorter.record(encoder, this.#particleCount);
    this.#isSorted = true;
  }

  /**
   * Rows as in `ParticleFormat`, but only `count` apart. Written directly instead of through
   * `StructArray`, since there can be millions.
   */
  #packParticles(positions: Float32Array, count: number, velocity: Vec3): Uint32Array<ArrayBuffer> {
    const { rows, densityAtRest } = this.format;
    const { cellSize, maxParticles } = this.config;
    const corner = this.#corner;
    const words = new Uint32Array((count * rows * ROW_BYTES) / 4);
    const floats = new Float32Array(words.buffer);
    const solverVelocity = this.#toSolverVelocity(velocity);
    for (let i = 0; i < count; i++) {
      const place = 4 * i;
      for (let axis = 0; axis < 3; axis++) {
        const world = positions[i * 3 + axis]!;
        floats[place + axis] = (world - corner[axis]!) / cellSize;
      }
      words[place + 3] = densityAtRest;
      const motion = 4 * (count + i);
      floats.set(solverVelocity, motion);
      words[motion + 3] = (this.#nextParticle + i) % maxParticles;
    }
    return words;
  }

  #writeParticles(data: Uint32Array<ArrayBuffer>, count: number): void {
    const { rows, capacity } = this.format;
    const { queue } = this.device;
    const beforeWrap = Math.min(count, capacity - this.#nextParticle);
    for (let row = 0; row < rows; row++) {
      const from = row * count * ROW_BYTES;
      const to = row * capacity * ROW_BYTES;
      const size = beforeWrap * ROW_BYTES;
      const start = to + this.#nextParticle * ROW_BYTES;
      queue.writeBuffer(this.particleBuffer, start, data.buffer, from, size);
      if (beforeWrap < count) {
        const rest = count * ROW_BYTES - size;
        queue.writeBuffer(this.particleBuffer, to, data.buffer, from + size, rest);
      }
    }
  }

  /** Finds the oldest particles by their id, because sorting has moved them. */
  #recycleParticles(data: Uint32Array<ArrayBuffer>, count: number): void {
    const header = new Uint32Array([this.#nextParticle, count, 0, 0]);
    const incoming = this.device.createBuffer({
      label: 'incoming particles',
      size: header.byteLength + data.byteLength,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    this.device.queue.writeBuffer(incoming, 0, header);
    this.device.queue.writeBuffer(incoming, header.byteLength, data);

    this.#recyclePipeline ??= createStagePipeline(this.device, 'recycle particles', [
      this.format.wgsl,
      recycleParticlesWgsl,
    ]);
    const stage = bindStage(this.device, this.#recyclePipeline, [incoming, this.particleBuffer]);
    const encoder = this.device.createCommandEncoder({ label: 'recycle particles' });
    const pass = encoder.beginComputePass({ label: 'recycle particles' });
    runStage(pass, stage, this.#particleCount);
    pass.end();
    this.device.queue.submit([encoder.finish()]);
    incoming.destroy();
  }

  #toSolverVelocity(velocity: Vec3): Vec3 {
    return scale(velocity, this.config.timeStep / this.config.cellSize);
  }
}

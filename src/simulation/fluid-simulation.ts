import { StructArray } from '../gpu/struct';
import { add, scale, subtract, type Vec3 } from '../math/vec3';
import type { Collider } from './collider';
import { ColliderSet } from './collider-set';
import { PARTICLES_PER_CELL, squashedDepth, worldToGrid, type SimulationConfig } from './config';
import { Drift, wrapOffset, type CellOffset } from './drift';
import { Foam } from './foam';
import { colliderStructWgsl, MAX_COLLIDERS, SimulationParams, storeColliderWgsl } from './layouts';
import { particleFormat, type ParticleFormat } from './particle-format';
import { ParticleSorter } from './particle-sorter';
import { Sea } from './sea';
import accumulatorWgsl from './shaders/accumulator.wgsl?raw';
import colliderWgsl from './shaders/collider.wgsl?raw';
import gridToParticlesWgsl from './shaders/grid-to-particles.wgsl?raw';
import kernelWgsl from './shaders/kernel.wgsl?raw';
import moveCollidersWgsl from './shaders/move-colliders.wgsl?raw';
import particlesToGridWgsl from './shaders/particles-to-grid.wgsl?raw';
import reactionWgsl from './shaders/reaction.wgsl?raw';
import recycleParticlesWgsl from './shaders/recycle-particles.wgsl?raw';
import stirWgsl from './shaders/stir.wgsl?raw';
import updateGridWgsl from './shaders/update-grid.wgsl?raw';
import windowWgsl from './shaders/window.wgsl?raw';
import { bindStage, createStage, createStagePipeline, runStage, type Stage } from './stage';
import { SurfaceParticles } from './surface-particles';
import { packSwells, type Swell } from './swell';
import { placeWindow, type GridWindow } from './window';

/** Moves the water around a ray, like dragging a stick through it. World units. */
export interface Stir {
  readonly origin: Vec3;
  /** Unit length. */
  readonly direction: Vec3;
  readonly velocity: Vec3;
  readonly radius: number;
}

/** Memory and speed. None of these change what the water does by more than rounding. */
export interface SolverOptions {
  readonly compactParticles?: boolean;
  /** Most foam particles. */
  readonly maxFoam?: number;
  readonly liveFoamOnly?: boolean;
}

/** More than this is hard to see and only costs time. */
const DEFAULT_MAX_FOAM = 2 ** 18;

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
 * to particles.
 * With a sea, the grid is only a window that can move through the tank. If that sea is endless, the
 * tank itself moves too.
 * Positions on the GPU are in grid cells, counted from the corner of the tank. See docs/architecture.md.
 */
export class FluidSimulation {
  readonly particleBuffer: GPUBuffer;
  readonly colliders: ColliderSet;
  readonly foam: Foam;
  /** How particles are stored in `particleBuffer`. */
  readonly format: ParticleFormat;
  readonly surface: SurfaceParticles;
  /** Null if the grid covers the whole tank. */
  readonly sea: Sea | null;
  /** Frames between sorting the particles. 0 is never. */
  sortInterval = 0;
  /** Whether to keep `surface` up to date. */
  findsSurface = false;

  readonly #params = new StructArray(SimulationParams);
  readonly #paramsBuffer: GPUBuffer;
  readonly #reactionBuffer: GPUBuffer;
  readonly #accumulatorBuffer: GPUBuffer;
  readonly #gridBuffer: GPUBuffer;
  readonly #cellCount: number;
  readonly #particlesToGrid: Stage;
  readonly #updateGrid: Stage;
  readonly #moveColliders: Stage;
  readonly #gridToParticles: Stage;
  #recyclePipeline: GPUComputePipeline | null = null;
  #particleCount = 0;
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
  #swells: readonly Swell[] = [];
  #stir: Stir | null = null;
  /** Seconds. */
  #time = 0;

  constructor(
    readonly device: GPUDevice,
    readonly config: SimulationConfig,
    options: SolverOptions = {},
  ) {
    const { gridSize, maxParticles } = config;
    this.format = particleFormat(options.compactParticles ?? false);
    this.#window = placeWindow(config, this.#windowCenter);
    this.#cellCount = gridSize[0] * gridSize[1] * gridSize[2];

    const createBuffer = (label: string, size: number, usage: GPUBufferUsageFlags) =>
      device.createBuffer({ label, size, usage });
    const { STORAGE, UNIFORM, COPY_DST, COPY_SRC } = GPUBufferUsage;
    this.particleBuffer = createBuffer(
      'particles',
      maxParticles * this.format.size,
      STORAGE | COPY_DST | COPY_SRC,
    );
    this.#accumulatorBuffer = createBuffer(
      'grid accumulator',
      this.#cellCount * ACCUMULATOR_CELL_BYTES,
      STORAGE,
    );
    this.#gridBuffer = createBuffer('grid', this.#cellCount * GRID_CELL_BYTES, STORAGE);
    this.#paramsBuffer = createBuffer(
      'simulation params',
      SimulationParams.size,
      UNIFORM | COPY_DST,
    );
    this.#reactionBuffer = createBuffer(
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
    });

    this.setViscosity(config.viscosity);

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
      [...colliderModule, windowWgsl, stirWgsl, accumulatorWgsl, reactionWgsl, updateGridWgsl],
      [
        this.#paramsBuffer,
        this.#accumulatorBuffer,
        this.#gridBuffer,
        this.colliders.buffer,
        this.#reactionBuffer,
      ],
    );
    this.#moveColliders = createStage(
      device,
      'move colliders',
      [...colliderModule, windowWgsl, storeColliderWgsl, reactionWgsl, moveCollidersWgsl],
      [this.#paramsBuffer, this.colliders.buffer, this.#reactionBuffer],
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
      [this.#paramsBuffer, this.particleBuffer, this.#gridBuffer, this.colliders.buffer],
    );
    const sources = {
      params: this.#paramsBuffer,
      particles: this.particleBuffer,
      format: this.format,
      grid: this.#gridBuffer,
      colliders: this.colliders.buffer,
    };
    this.sea = config.sea && new Sea(device, config, sources);
    this.foam = new Foam(device, {
      ...sources,
      seaFlows: this.sea?.flows ?? null,
      capacity: Math.min(options.maxFoam ?? DEFAULT_MAX_FOAM, maxParticles),
      liveOnly: options.liveFoamOnly ?? true,
    });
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

  /**
   * How far the tank has moved from where it started, in metres. Always zero unless the sea is endless.
   * Positions on the GPU do not include it.
   */
  get drift(): Vec3 {
    const [x, z] = this.#driftCells;
    return [x * this.config.cellSize, 0, z * this.config.cellSize];
  }

  /** Where the corner of the tank is now. */
  get #corner(): Vec3 {
    return add(this.config.tankOrigin, this.drift);
  }

  /** Depth of the water at rest in metres, if it were spread evenly over the grid. */
  get waterDepth(): number {
    return squashedDepth(this.config, this.#unsquashedDepth, this.#weight) * this.config.cellSize;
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
  }

  /** Waves that cross the whole sea. Only has an effect if there is one. */
  setSwells(swells: readonly Swell[]): void {
    this.#swells = swells;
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
    this.#particleCount = 0;
    this.#nextParticle = 0;
    this.#isSorted = false;
    this.#framesUntilSort = 0;
    this.#surfaceIsCurrent = false;
    this.foam.clear();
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
  }

  /**
   * Records `substeps` steps of `config.timeStep` seconds each. Foam moves once per call, so call this
   * once per frame.
   */
  step(encoder: GPUCommandEncoder, substeps: number): void {
    if (substeps === 0 || this.#particleCount === 0) return;
    const previous = this.#window;
    const [shiftX, shiftZ] = this.#placeWindow();
    const hasShifted = shiftX !== 0 || shiftZ !== 0;
    const previousOrigin = subtract(previous.origin, [shiftX, 0, shiftZ]);
    const gridOffset = wrapOffset(this.#driftCells, this.config.gridSize);
    if (hasShifted) this.colliders.drift = this.drift;
    this.#uploadStir();
    this.#uploadSwells(substeps);
    this.#params.set(0, {
      particleCount: this.#particleCount,
      substeps,
      waterDepth: this.waterDepth / this.config.cellSize,
      unsquashedDepth: this.#unsquashedDepth,
      windowOrigin: this.#window.origin,
      openSides: this.#window.openSides,
      previousOrigin,
      previousOpenSides: previous.openSides,
      shift: [shiftX, 0, shiftZ],
      gridOffset: [gridOffset[0], 0, gridOffset[1]],
      seaOffset: wrapOffset(this.#driftCells, this.config.worldSize),
    });
    this.device.queue.writeBuffer(this.#paramsBuffer, 0, this.#params.data);

    if (hasShifted) {
      const pass = encoder.beginComputePass({ label: 'drift' });
      this.#drift?.record(pass, this.#particleCount);
      pass.end();
    }
    this.#sort(encoder);

    const pass = encoder.beginComputePass({ label: 'fluid simulation' });
    if (this.#window.origin.some((cell, axis) => cell !== previousOrigin[axis])) {
      this.sea?.moveWindow(pass, this.#particleCount);
    }
    for (let i = 0; i < substeps; i++) {
      runStage(pass, this.#particlesToGrid, this.#particleCount);
      runStage(pass, this.#updateGrid, this.#cellCount);
      runStage(pass, this.#moveColliders);
      this.sea?.substep(pass);
      runStage(pass, this.#gridToParticles, this.#particleCount);
    }
    this.foam.step(pass, this.#particleCount);
    this.sea?.finish(pass);
    if (this.findsSurface) {
      this.surface.reset();
      this.surface.step(pass, this.#particleCount);
    }
    this.#surfaceIsCurrent = this.findsSurface;
    pass.end();
  }

  destroy(): void {
    this.particleBuffer.destroy();
    this.#accumulatorBuffer.destroy();
    this.#gridBuffer.destroy();
    this.#paramsBuffer.destroy();
    this.#reactionBuffer.destroy();
    this.colliders.destroy();
    this.foam.destroy();
    this.surface.destroy();
    this.sea?.destroy();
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
      cellCount: this.#cellCount,
    });
    this.#sorter.record(encoder, this.#particleCount);
    this.#isSorted = true;
  }

  /** Written directly instead of through `StructArray`, since there can be millions. */
  #packParticles(positions: Float32Array, count: number, velocity: Vec3): Uint32Array<ArrayBuffer> {
    const { size, offsets, density } = this.format;
    const { cellSize, maxParticles } = this.config;
    const corner = this.#corner;
    const words = new Uint32Array((count * size) / 4);
    const floats = new Float32Array(words.buffer);
    const solverVelocity = this.#toSolverVelocity(velocity);
    for (let i = 0; i < count; i++) {
      const start = (i * size) / 4;
      for (let axis = 0; axis < 3; axis++) {
        const world = positions[i * 3 + axis]!;
        floats[start + offsets.position / 4 + axis] = (world - corner[axis]!) / cellSize;
      }
      floats.set(solverVelocity, start + offsets.velocity / 4);
      words[start + density.offset / 4] = density.atRest;
      words[start + offsets.id / 4] = (this.#nextParticle + i) % maxParticles;
    }
    return words;
  }

  #writeParticles(data: Uint32Array<ArrayBuffer>, count: number): void {
    const { size } = this.format;
    const { queue } = this.device;
    const beforeWrap = Math.min(count, this.config.maxParticles - this.#nextParticle);
    const start = this.#nextParticle * size;
    queue.writeBuffer(this.particleBuffer, start, data.buffer, 0, beforeWrap * size);
    if (beforeWrap < count) {
      queue.writeBuffer(this.particleBuffer, 0, data.buffer, beforeWrap * size);
    }
  }

  /** Finds the oldest particles by their id, because sorting has moved them. */
  #recycleParticles(data: Uint32Array<ArrayBuffer>, count: number): void {
    const { size, offsets } = this.format;
    const header = new Uint32Array([this.#nextParticle, count, this.config.maxParticles]);
    const incoming = this.device.createBuffer({
      label: 'incoming particles',
      size: header.byteLength + data.byteLength,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    this.device.queue.writeBuffer(incoming, 0, header);
    this.device.queue.writeBuffer(incoming, header.byteLength, data);

    this.#recyclePipeline ??= createStagePipeline(this.device, 'recycle particles', [
      `const PARTICLE_WORDS = ${size / 4}u;\nconst ID_WORD = ${offsets.id / 4}u;\n`,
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

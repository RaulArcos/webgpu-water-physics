import { StructArray } from '../gpu/struct';
import { scale, type Vec3 } from '../math/vec3';
import type { Collider } from './collider';
import { ColliderSet } from './collider-set';
import { PARTICLES_PER_CELL, worldToGrid, type SimulationConfig } from './config';
import { ColliderLayout, MAX_COLLIDERS, ParticleLayout, SimulationParams } from './layouts';
import accumulatorWgsl from './shaders/accumulator.wgsl?raw';
import colliderWgsl from './shaders/collider.wgsl?raw';
import gridToParticlesWgsl from './shaders/grid-to-particles.wgsl?raw';
import kernelWgsl from './shaders/kernel.wgsl?raw';
import moveCollidersWgsl from './shaders/move-colliders.wgsl?raw';
import particlesToGridWgsl from './shaders/particles-to-grid.wgsl?raw';
import reactionWgsl from './shaders/reaction.wgsl?raw';
import updateGridWgsl from './shaders/update-grid.wgsl?raw';

/** Moves the water around a ray, like dragging a stick through it. World units. */
export interface Stir {
  readonly origin: Vec3;
  /** Unit length. */
  readonly direction: Vec3;
  readonly velocity: Vec3;
  readonly radius: number;
}

const WORKGROUP_SIZE = 64;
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

interface Stage {
  readonly pipeline: GPUComputePipeline;
  readonly bindings: GPUBindGroup;
}

/**
 * MLS-MPM fluid solver. Knows nothing about rendering or the DOM.
 *
 * Each substep runs four compute stages: particles to grid, grid update, collider motion, and grid
 * to particles.
 * Positions on the GPU are in grid cells. See docs/architecture.md.
 */
export class FluidSimulation {
  readonly particleBuffer: GPUBuffer;
  readonly colliders: ColliderSet;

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
  #particleCount = 0;
  #nextParticle = 0;

  constructor(
    readonly device: GPUDevice,
    readonly config: SimulationConfig,
  ) {
    const { gridSize, maxParticles } = config;
    this.#cellCount = gridSize[0] * gridSize[1] * gridSize[2];

    const createBuffer = (label: string, size: number, usage: GPUBufferUsageFlags) =>
      device.createBuffer({ label, size, usage });
    const { STORAGE, UNIFORM, COPY_DST, COPY_SRC } = GPUBufferUsage;
    this.particleBuffer = createBuffer(
      'particles',
      maxParticles * ParticleLayout.size,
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
      soundSpeed: config.soundSpeed,
      foamDecay: config.foamDecay,
      densityCorrection: config.densityCorrection,
      isLooped: config.isLooped ? 1 : 0,
      streamStrength: 1 - Math.exp(-config.timeStep / STREAM_RESPONSE_SECONDS),
      streamReach: gridSize[0] * STREAM_REACH,
    });

    this.setViscosity(config.viscosity);

    const colliderModule = [
      ColliderLayout.wgsl,
      `const MAX_COLLIDERS = ${MAX_COLLIDERS};\n`,
      colliderWgsl,
    ];
    this.#particlesToGrid = this.#createStage(
      'particles to grid',
      [ParticleLayout.wgsl, kernelWgsl, accumulatorWgsl, particlesToGridWgsl],
      [this.#paramsBuffer, this.particleBuffer, this.#accumulatorBuffer],
    );
    this.#updateGrid = this.#createStage(
      'update grid',
      [...colliderModule, accumulatorWgsl, reactionWgsl, updateGridWgsl],
      [
        this.#paramsBuffer,
        this.#accumulatorBuffer,
        this.#gridBuffer,
        this.colliders.buffer,
        this.#reactionBuffer,
      ],
    );
    this.#moveColliders = this.#createStage(
      'move colliders',
      [...colliderModule, reactionWgsl, moveCollidersWgsl],
      [this.#paramsBuffer, this.colliders.buffer, this.#reactionBuffer],
    );
    this.#gridToParticles = this.#createStage(
      'grid to particles',
      [...colliderModule, ParticleLayout.wgsl, kernelWgsl, gridToParticlesWgsl],
      [this.#paramsBuffer, this.particleBuffer, this.#gridBuffer, this.colliders.buffer],
    );
  }

  get particleCount(): number {
    return this.#particleCount;
  }

  /** Adds water at packed xyz world positions. Once full, the oldest particles are reused. */
  addParticles(positions: Float32Array, velocity: Vec3 = [0, 0, 0]): void {
    const { maxParticles } = this.config;
    const count = Math.min(positions.length / 3, maxParticles);
    if (count === 0) return;

    // Written directly instead of through StructArray, since there can be millions.
    const { offsets, size } = ParticleLayout;
    const data = new Float32Array((count * size) / 4);
    const solverVelocity = this.#toSolverVelocity(velocity);
    const { tankOrigin, cellSize } = this.config;
    for (let i = 0; i < count; i++) {
      const start = (i * size) / 4;
      for (let axis = 0; axis < 3; axis++) {
        const world = positions[i * 3 + axis]!;
        data[start + offsets.position / 4 + axis] = (world - tankOrigin[axis]!) / cellSize;
      }
      data[start + offsets.density / 4] = PARTICLES_PER_CELL;
      data.set(solverVelocity, start + offsets.velocity / 4);
    }

    const stride = size;
    const beforeWrap = Math.min(count, maxParticles - this.#nextParticle);
    const { queue } = this.device;
    queue.writeBuffer(
      this.particleBuffer,
      this.#nextParticle * stride,
      data.buffer,
      0,
      beforeWrap * stride,
    );
    if (beforeWrap < count) {
      queue.writeBuffer(this.particleBuffer, 0, data.buffer, beforeWrap * stride);
    }
    this.#nextParticle = (this.#nextParticle + count) % maxParticles;
    this.#particleCount = Math.min(this.#particleCount + count, maxParticles);
  }

  clear(): void {
    this.#particleCount = 0;
    this.#nextParticle = 0;
  }

  setGravity(gravity: Vec3): void {
    const { timeStep, cellSize } = this.config;
    this.#params.set(0, { gravity: scale(gravity, timeStep ** 2 / cellSize) });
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
    if (!stir) {
      this.#params.set(0, { stirStrength: 0 });
      return;
    }
    this.#params.set(0, {
      stirOrigin: worldToGrid(this.config, stir.origin),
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

  /** Records `substeps` steps of `config.timeStep` seconds each. */
  step(encoder: GPUCommandEncoder, substeps: number): void {
    if (substeps === 0 || this.#particleCount === 0) return;
    this.#params.set(0, { particleCount: this.#particleCount });
    this.device.queue.writeBuffer(this.#paramsBuffer, 0, this.#params.data);

    const particleGroups = Math.ceil(this.#particleCount / WORKGROUP_SIZE);
    const cellGroups = Math.ceil(this.#cellCount / WORKGROUP_SIZE);
    const pass = encoder.beginComputePass({ label: 'fluid simulation' });
    const run = (stage: Stage, workgroups: number) => {
      pass.setPipeline(stage.pipeline);
      pass.setBindGroup(0, stage.bindings);
      pass.dispatchWorkgroups(workgroups);
    };
    for (let i = 0; i < substeps; i++) {
      run(this.#particlesToGrid, particleGroups);
      run(this.#updateGrid, cellGroups);
      run(this.#moveColliders, 1);
      run(this.#gridToParticles, particleGroups);
    }
    pass.end();
  }

  destroy(): void {
    this.particleBuffer.destroy();
    this.#accumulatorBuffer.destroy();
    this.#gridBuffer.destroy();
    this.#paramsBuffer.destroy();
    this.#reactionBuffer.destroy();
    this.colliders.destroy();
  }

  #toSolverVelocity(velocity: Vec3): Vec3 {
    return scale(velocity, this.config.timeStep / this.config.cellSize);
  }

  #createStage(label: string, modules: string[], buffers: GPUBuffer[]): Stage {
    const module = this.device.createShaderModule({
      label,
      code: [SimulationParams.wgsl, ...modules].join('\n'),
    });
    const pipeline = this.device.createComputePipeline({
      label,
      layout: 'auto',
      compute: { module },
    });
    const bindings = this.device.createBindGroup({
      label,
      layout: pipeline.getBindGroupLayout(0),
      entries: buffers.map((buffer, binding) => ({ binding, resource: { buffer } })),
    });
    return { pipeline, bindings };
  }
}

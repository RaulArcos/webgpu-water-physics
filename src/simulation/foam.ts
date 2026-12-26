import { ColliderLayout, FoamLayout, MAX_COLLIDERS, ParticleLayout } from './layouts';
import colliderWgsl from './shaders/collider.wgsl?raw';
import kernelWgsl from './shaders/kernel.wgsl?raw';
import moveFoamWgsl from './shaders/move-foam.wgsl?raw';
import spawnFoamWgsl from './shaders/spawn-foam.wgsl?raw';
import { createStage, runStage, type Stage } from './stage';

/** More than this is hard to see and only costs time. */
const MAX_FOAM = 2 ** 18;

export interface FoamSources {
  readonly params: GPUBuffer;
  readonly particles: GPUBuffer;
  readonly grid: GPUBuffer;
  readonly colliders: GPUBuffer;
  /** Most bubbles to keep, unless `MAX_FOAM` is lower. */
  readonly capacity: number;
}

/**
 * Air in the water: spray, surface foam and bubbles.
 *
 * These are extra particles that follow the water but never push it. They live in a ring, so once it
 * is full, new ones replace the oldest.
 */
export class Foam {
  readonly buffer: GPUBuffer;
  readonly capacity: number;
  #enabled = true;
  readonly #device: GPUDevice;
  readonly #cursor: GPUBuffer;
  readonly #spawn: Stage;
  readonly #move: Stage;

  constructor(device: GPUDevice, sources: FoamSources) {
    this.#device = device;
    this.capacity = Math.min(sources.capacity, MAX_FOAM);
    const usage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC;
    this.buffer = device.createBuffer({
      label: 'foam',
      size: this.capacity * FoamLayout.size,
      usage,
    });
    this.#cursor = device.createBuffer({ label: 'foam cursor', size: 4, usage });

    this.#spawn = createStage(
      device,
      'spawn foam',
      [ParticleLayout.wgsl, FoamLayout.wgsl, spawnFoamWgsl],
      [sources.params, sources.particles, this.buffer, this.#cursor],
    );
    this.#move = createStage(
      device,
      'move foam',
      [
        ColliderLayout.wgsl,
        `const MAX_COLLIDERS = ${MAX_COLLIDERS};\n`,
        colliderWgsl,
        FoamLayout.wgsl,
        kernelWgsl,
        moveFoamWgsl,
      ],
      [sources.params, this.buffer, sources.grid, sources.colliders],
    );
  }

  get enabled(): boolean {
    return this.#enabled;
  }

  /** Turning it off removes the foam and saves its cost. */
  set enabled(value: boolean) {
    if (this.#enabled && !value) this.clear();
    this.#enabled = value;
  }

  step(pass: GPUComputePassEncoder, particleCount: number): void {
    if (!this.#enabled) return;
    runStage(pass, this.#move, this.capacity);
    runStage(pass, this.#spawn, particleCount);
  }

  clear(): void {
    const encoder = this.#device.createCommandEncoder({ label: 'clear foam' });
    encoder.clearBuffer(this.buffer);
    this.#device.queue.submit([encoder.finish()]);
  }

  destroy(): void {
    this.buffer.destroy();
    this.#cursor.destroy();
  }
}

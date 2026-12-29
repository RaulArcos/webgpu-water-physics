import { colliderStructWgsl, FoamLayout, foamWgsl, storeFoamWgsl } from './layouts';
import type { ParticleFormat } from './particle-format';
import type { Sea } from './sea';
import calmWgsl from './shaders/calm.wgsl?raw';
import colliderWgsl from './shaders/collider.wgsl?raw';
import kernelWgsl from './shaders/kernel.wgsl?raw';
import moveFoamWgsl from './shaders/move-foam.wgsl?raw';
import noCalmWgsl from './shaders/no-calm.wgsl?raw';
import seaWgsl from './shaders/sea.wgsl?raw';
import spawnFoamWgsl from './shaders/spawn-foam.wgsl?raw';
import startFoamListWgsl from './shaders/start-foam-list.wgsl?raw';
import windowWgsl from './shaders/window.wgsl?raw';
import { createStage, runStage, runStageIndirect, type Stage } from './stage';

export interface FoamSources {
  readonly params: GPUBuffer;
  readonly particles: GPUBuffer;
  readonly format: ParticleFormat;
  readonly grid: GPUBuffer;
  readonly colliders: GPUBuffer;
  /** Speeds of the sea around the particles. Null without one. */
  readonly sea: Sea | null;
  /** Most bubbles to keep. */
  readonly capacity: number;
  /** Go through a list of the bubbles that exist, instead of all there is room for. */
  readonly liveOnly: boolean;
}

/**
 * The places of all bubbles that exist. Starts with the arguments of `drawIndirect`. There are two
 * lists in one array: a frame reads the last one while it writes the next.
 */
const FOAM_LIST_HEADER = new Uint32Array([4, 0, 0, 0, 0, 0, 0]);
const listStructWgsl = (access: 'atomic<u32>' | 'u32') => `
struct FoamList {
  vertexCount: u32,
  count: ${access},
  firstVertex: u32,
  firstInstance: u32,
  start: u32,
  previousStart: u32,
  previousCount: u32,
  places: array<u32>,
}
`;
/** For shaders that only read the list. */
export const foamListWgsl = listStructWgsl('u32');

/**
 * Air in the water: spray, surface foam and bubbles.
 *
 * These are extra particles that follow the water but never push it. They live in a ring, so once it
 * is full, new ones replace the oldest.
 */
export class Foam {
  readonly buffer: GPUBuffer;
  readonly capacity: number;
  readonly liveOnly: boolean;
  /** Also the arguments for drawing one quad per bubble. */
  readonly list: GPUBuffer;
  /** Turn off to keep new foam from appearing. What is there stays. */
  spawns = true;
  #enabled = true;
  readonly #device: GPUDevice;
  readonly #cursor: GPUBuffer;
  readonly #moveArguments: GPUBuffer;
  /** Takes the place of the sea where there is none. */
  readonly #noFlows: GPUBuffer;
  readonly #startList: Stage;
  readonly #spawn: Stage;
  readonly #move: Stage;

  constructor(device: GPUDevice, sources: FoamSources) {
    this.#device = device;
    this.capacity = sources.capacity;
    this.liveOnly = sources.liveOnly;
    const { STORAGE, INDIRECT, COPY_DST, COPY_SRC } = GPUBufferUsage;
    const createBuffer = (label: string, size: number, usage: GPUBufferUsageFlags) =>
      device.createBuffer({ label, size, usage: usage | STORAGE | COPY_DST | COPY_SRC });
    this.buffer = createBuffer('foam', this.capacity * FoamLayout.size, 0);
    this.list = createBuffer(
      'foam list',
      FOAM_LIST_HEADER.byteLength + 2 * this.capacity * 4,
      INDIRECT,
    );
    this.#cursor = createBuffer('foam cursor', 4, 0);
    this.#moveArguments = createBuffer('foam move arguments', 12, INDIRECT);
    this.#noFlows = createBuffer('no sea flows', 8, 0);
    this.#clearList();

    const constants =
      `const CAPACITY = ${this.capacity}u;\nconst LIVE_ONLY = ${this.liveOnly};\n` +
      listStructWgsl('atomic<u32>');
    this.#startList = createStage(
      device,
      'start foam list',
      [constants, startFoamListWgsl],
      [this.list, this.#moveArguments],
    );
    const columns = sources.sea?.columns;
    this.#spawn = createStage(
      device,
      'spawn foam',
      [
        constants,
        sources.format.wgsl,
        ...(columns ? [windowWgsl, seaWgsl, calmWgsl] : [noCalmWgsl]),
        foamWgsl,
        storeFoamWgsl,
        spawnFoamWgsl,
      ],
      [
        sources.params,
        sources.particles,
        this.buffer,
        this.#cursor,
        this.list,
        ...(columns ? [columns] : []),
      ],
    );
    this.#move = createStage(
      device,
      'move foam',
      [
        constants,
        colliderStructWgsl,
        colliderWgsl,
        foamWgsl,
        storeFoamWgsl,
        windowWgsl,
        seaWgsl,
        kernelWgsl,
        moveFoamWgsl,
      ],
      [
        sources.params,
        this.buffer,
        sources.grid,
        sources.colliders,
        this.list,
        sources.sea?.flows ?? this.#noFlows,
      ],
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
    runStage(pass, this.#startList);
    if (this.liveOnly) runStageIndirect(pass, this.#move, this.#moveArguments);
    else runStage(pass, this.#move, this.capacity);
    if (this.spawns) runStage(pass, this.#spawn, particleCount);
  }

  clear(): void {
    this.#clearList();
    const encoder = this.#device.createCommandEncoder({ label: 'clear foam' });
    encoder.clearBuffer(this.buffer);
    this.#device.queue.submit([encoder.finish()]);
  }

  destroy(): void {
    this.buffer.destroy();
    this.list.destroy();
    this.#cursor.destroy();
    this.#moveArguments.destroy();
    this.#noFlows.destroy();
  }

  #clearList(): void {
    this.#device.queue.writeBuffer(this.list, 0, FOAM_LIST_HEADER);
  }
}

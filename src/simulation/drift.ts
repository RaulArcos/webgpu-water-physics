import type { Vec3 } from '../math/vec3';
import type { SimulationConfig } from './config';
import { FoamLayout, colliderStructWgsl } from './layouts';
import type { ParticleFormat } from './particle-format';
import seaWgsl from './shaders/sea.wgsl?raw';
import shiftCollidersWgsl from './shaders/shift-colliders.wgsl?raw';
import shiftFoamWgsl from './shaders/shift-foam.wgsl?raw';
import shiftParticlesWgsl from './shaders/shift-particles.wgsl?raw';
import shiftSeaWgsl from './shaders/shift-sea.wgsl?raw';
import windowWgsl from './shaders/window.wgsl?raw';
import type { Sea } from './sea';
import { createStage, runStage, type Stage } from './stage';

export type CellOffset = readonly [x: number, z: number];

export interface DriftSources {
  readonly params: GPUBuffer;
  readonly particles: GPUBuffer;
  readonly format: ParticleFormat;
  readonly colliders: GPUBuffer;
  readonly foam: GPUBuffer;
  readonly sea: Sea;
}

/** The tank moves this many cells at a time. Its far edges are too far away to see that. */
const BLOCK = 16;

/**
 * Lets a tank travel through an endless sea.
 *
 * The solver always works in a tank of the same size, so its numbers stay small and exact. When the
 * window gets away from the middle, the tank moves under it and everything in it is shifted back by
 * as much. Only the CPU knows how far the tank has come, in whole cells.
 */
export class Drift {
  readonly #config: SimulationConfig;
  readonly #foamCount: number;
  readonly #seaCount: number;
  readonly #stages: Record<'particles' | 'foam' | 'colliders' | 'sea', Stage>;

  constructor(device: GPUDevice, config: SimulationConfig, sources: DriftSources) {
    const { params, particles, format, colliders, foam, sea } = sources;
    this.#config = config;
    this.#foamCount = foam.size / FoamLayout.size;
    this.#seaCount = config.worldSize[0] * config.worldSize[2];
    this.#stages = {
      particles: createStage(
        device,
        'shift particles',
        [format.wgsl, format.storeWgsl, shiftParticlesWgsl],
        [params, particles],
      ),
      foam: createStage(device, 'shift foam', [FoamLayout.wgsl, shiftFoamWgsl], [params, foam]),
      colliders: createStage(
        device,
        'shift colliders',
        [colliderStructWgsl, shiftCollidersWgsl],
        [params, colliders],
      ),
      sea: createStage(
        device,
        'shift sea',
        [windowWgsl, seaWgsl, shiftSeaWgsl],
        [params, sea.heights, sea.flows],
      ),
    };
  }

  /** How many cells to move the tank, so that `center` gets back near its middle. */
  shiftTowards([x, z]: readonly [x: number, z: number]): CellOffset {
    const { cellSize } = this.#config;
    const blocks = (distance: number) => Math.trunc(distance / cellSize / BLOCK) * BLOCK;
    return [blocks(x), blocks(z)];
  }

  /** Call after the params have the new shift, before anything else reads the positions. */
  record(pass: GPUComputePassEncoder, particleCount: number): void {
    runStage(pass, this.#stages.particles, particleCount);
    runStage(pass, this.#stages.foam, this.#foamCount);
    runStage(pass, this.#stages.colliders);
    runStage(pass, this.#stages.sea, this.#seaCount);
  }
}

/** Where cell 0 is stored after moving `offset` cells through storage that wraps around at `size`. */
export function wrapOffset([x, z]: CellOffset, size: Vec3): CellOffset {
  const wrap = (value: number, length: number) => ((value % length) + length) % length;
  return [wrap(x, size[0]), wrap(z, size[2])];
}

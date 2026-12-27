import spreadSumsWgsl from './shaders/spread-sums.wgsl?raw';
import sumBlocksWgsl from './shaders/sum-blocks.wgsl?raw';
import { createStage, runStage, type Stage } from './stage';

const BLOCK_SIZE = 64;

/**
 * Replaces every u32 in a buffer by the sum of the ones before it.
 *
 * Works in levels: each is the sums of blocks of the level below, until one block is left.
 */
export class PrefixSum {
  readonly #levels: GPUBuffer[] = [];
  readonly #stages: { readonly stage: Stage; readonly blocks: number }[] = [];

  constructor(device: GPUDevice, values: GPUBuffer, length: number) {
    const up: { stage: Stage; blocks: number }[] = [];
    const down: { stage: Stage; blocks: number }[] = [];
    const constants = `const BLOCK_SIZE = ${BLOCK_SIZE}u;\n`;
    let level = values;
    let blocks = length;
    do {
      blocks = Math.ceil(blocks / BLOCK_SIZE);
      const sums = device.createBuffer({
        label: 'prefix sums',
        size: blocks * 4,
        usage: GPUBufferUsage.STORAGE,
      });
      this.#levels.push(sums);
      // The top level is a single block that starts at zero, which is what new buffers contain.
      if (blocks > 1) {
        const stage = createStage(device, 'sum blocks', [constants, sumBlocksWgsl], [level, sums]);
        up.push({ stage, blocks });
      }
      const stage = createStage(device, 'spread sums', [constants, spreadSumsWgsl], [level, sums]);
      down.unshift({ stage, blocks });
      level = sums;
    } while (blocks > 1);
    this.#stages = [...up, ...down];
  }

  run(pass: GPUComputePassEncoder): void {
    for (const { stage, blocks } of this.#stages) runStage(pass, stage, blocks);
  }

  destroy(): void {
    for (const level of this.#levels) level.destroy();
  }
}

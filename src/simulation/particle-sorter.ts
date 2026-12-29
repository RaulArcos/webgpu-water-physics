import type { Vec3 } from '../math/vec3';
import { ROW_BYTES, type ParticleFormat } from './particle-format';
import { PrefixSum } from './prefix-sum';
import countParticlesWgsl from './shaders/count-particles.wgsl?raw';
import scatterParticlesWgsl from './shaders/scatter-particles.wgsl?raw';
import sortKeyWgsl from './shaders/sort-key.wgsl?raw';
import windowWgsl from './shaders/window.wgsl?raw';
import { createStage, runStage, type Stage } from './stage';

export interface SorterOptions {
  readonly params: GPUBuffer;
  readonly particles: GPUBuffer;
  readonly format: ParticleFormat;
  readonly gridSize: Vec3;
}

/** Blocks in sort-key.wgsl. */
const BLOCK = 4;

/**
 * Sorts particles by position, so that neighbours in the water are neighbours in memory. A counting
 * sort: count the particles per key, add up the counts to get where each key starts, then copy.
 */
export class ParticleSorter {
  readonly #particles: GPUBuffer;
  readonly #sorted: GPUBuffer;
  readonly #counts: GPUBuffer;
  readonly #format: ParticleFormat;
  readonly #count: Stage;
  readonly #addUp: PrefixSum;
  readonly #scatter: Stage;

  constructor(device: GPUDevice, { params, particles, format, gridSize }: SorterOptions) {
    const { STORAGE, COPY_DST, COPY_SRC } = GPUBufferUsage;
    const keyCount = gridSize.reduce((count, cells) => count * Math.ceil(cells / BLOCK) * BLOCK, 1);
    this.#particles = particles;
    this.#format = format;
    this.#sorted = device.createBuffer({
      label: 'sorted particles',
      size: particles.size,
      usage: STORAGE | COPY_SRC,
    });
    this.#counts = device.createBuffer({
      label: 'particles per key',
      size: keyCount * 4,
      usage: STORAGE | COPY_DST,
    });
    this.#count = createStage(
      device,
      'count particles',
      [windowWgsl, sortKeyWgsl, format.wgsl, countParticlesWgsl],
      [params, particles, this.#counts],
    );
    this.#addUp = new PrefixSum(device, this.#counts, keyCount);
    this.#scatter = createStage(
      device,
      'scatter particles',
      [windowWgsl, sortKeyWgsl, format.wgsl, scatterParticlesWgsl],
      [params, particles, this.#sorted, this.#counts],
    );
  }

  record(encoder: GPUCommandEncoder, particleCount: number): void {
    encoder.clearBuffer(this.#counts);
    const pass = encoder.beginComputePass({ label: 'sort particles' });
    runStage(pass, this.#count, particleCount);
    this.#addUp.run(pass);
    runStage(pass, this.#scatter, particleCount);
    pass.end();
    const { rows, capacity } = this.#format;
    for (let row = 0; row < rows; row++) {
      const start = row * capacity * ROW_BYTES;
      const size = particleCount * ROW_BYTES;
      encoder.copyBufferToBuffer(this.#sorted, start, this.#particles, start, size);
    }
  }

  destroy(): void {
    this.#sorted.destroy();
    this.#counts.destroy();
    this.#addUp.destroy();
  }
}

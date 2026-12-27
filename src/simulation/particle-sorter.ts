import type { ParticleFormat } from './particle-format';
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
  readonly cellCount: number;
}

/** See `sortKey` in sort-key.wgsl. */
const KEYS_PER_CELL = 4;

/**
 * Sorts particles by position, so that neighbours in the water are neighbours in memory. A counting
 * sort: count the particles per key, add up the counts to get where each key starts, then copy.
 */
export class ParticleSorter {
  readonly #particles: GPUBuffer;
  readonly #sorted: GPUBuffer;
  readonly #counts: GPUBuffer;
  readonly #particleSize: number;
  readonly #count: Stage;
  readonly #addUp: PrefixSum;
  readonly #scatter: Stage;

  constructor(device: GPUDevice, { params, particles, format, cellCount }: SorterOptions) {
    const { STORAGE, COPY_DST, COPY_SRC } = GPUBufferUsage;
    const keyCount = cellCount * KEYS_PER_CELL;
    this.#particles = particles;
    this.#particleSize = format.size;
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
      [
        windowWgsl,
        sortKeyWgsl,
        `const PARTICLE_WORDS = ${format.size / 4}u;\n`,
        scatterParticlesWgsl,
      ],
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
    const size = particleCount * this.#particleSize;
    encoder.copyBufferToBuffer(this.#sorted, 0, this.#particles, 0, size);
  }

  destroy(): void {
    this.#sorted.destroy();
    this.#counts.destroy();
    this.#addUp.destroy();
  }
}

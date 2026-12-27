import type { ParticleFormat } from './particle-format';
import findSurfaceWgsl from './shaders/find-surface.wgsl?raw';
import windowWgsl from './shaders/window.wgsl?raw';
import { createStage, runStage, type Stage } from './stage';

/** Starts with the arguments of `drawIndirect`, so the GPU itself decides how much is drawn. */
const surfaceListWgsl = `
struct SurfaceList {
  vertexCount: u32,
  count: atomic<u32>,
  firstVertex: u32,
  firstInstance: u32,
  particles: array<u32>,
}
`;
const EMPTY = new Uint32Array([4, 0, 0, 0]);

export interface SurfaceSources {
  readonly params: GPUBuffer;
  readonly particles: GPUBuffer;
  readonly format: ParticleFormat;
  readonly grid: GPUBuffer;
  readonly maxParticles: number;
}

/** A list of the particles that are not hidden inside the water, for renderers. */
export class SurfaceParticles {
  /** Draw arguments for one quad per particle. Their indices follow from byte 16. */
  readonly buffer: GPUBuffer;
  readonly #device: GPUDevice;
  readonly #find: Stage;

  constructor(
    device: GPUDevice,
    { params, particles, grid, format, maxParticles }: SurfaceSources,
  ) {
    this.#device = device;
    const { STORAGE, INDIRECT, COPY_DST, COPY_SRC } = GPUBufferUsage;
    this.buffer = device.createBuffer({
      label: 'surface particles',
      size: EMPTY.byteLength + maxParticles * 4,
      usage: STORAGE | INDIRECT | COPY_DST | COPY_SRC,
    });
    this.#find = createStage(
      device,
      'find surface',
      [windowWgsl, format.wgsl, surfaceListWgsl, findSurfaceWgsl],
      [params, particles, grid, this.buffer],
    );
  }

  /** Call once per frame, before submitting `step`. */
  reset(): void {
    this.#device.queue.writeBuffer(this.buffer, 0, EMPTY);
  }

  step(pass: GPUComputePassEncoder, particleCount: number): void {
    runStage(pass, this.#find, particleCount);
  }

  destroy(): void {
    this.buffer.destroy();
  }
}

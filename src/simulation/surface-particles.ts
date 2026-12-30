import type { Vec3 } from '../math/vec3';
import type { ParticleFormat } from './particle-format';
import findSurfaceWgsl from './shaders/find-surface.wgsl?raw';
import surfaceListWgsl from './shaders/surface-list.wgsl?raw';
import windowWgsl from './shaders/window.wgsl?raw';
import { createStage, runStage, type Stage } from './stage';

/** Most particles that are drawn in pieces at the same time. */
const MOST_SPLIT = 2 ** 16;
/** Entries for each of them, see surface-list.wgsl. */
const PIECES = 8;

/** Starts with the arguments of `drawIndirect`, so the GPU itself decides how much is drawn. */
const writeListWgsl = `
const MOST_SPLIT = ${MOST_SPLIT}u;
struct SurfaceList {
  vertexCount: u32,
  count: atomic<u32>,
  firstVertex: u32,
  firstInstance: u32,
  splitCount: atomic<u32>,
  padding: array<u32, 3>,
  particles: array<u32>,
}
`;
const EMPTY = new Uint32Array([4, 0, 0, 0, 0, 0, 0, 0]);

export interface SurfaceSources {
  readonly params: GPUBuffer;
  readonly particles: GPUBuffer;
  readonly format: ParticleFormat;
  readonly grid: GPUBuffer;
  readonly maxParticles: number;
}

/** A list of the particles that are not hidden inside the water, for renderers. */
export class SurfaceParticles {
  /** Draw arguments for one quad per particle. Their indices follow from byte 32, see surface-list.wgsl. */
  readonly buffer: GPUBuffer;
  readonly #device: GPUDevice;
  /** Where the camera is, for the pieces. */
  readonly #viewer: GPUBuffer;
  readonly #find: Stage;

  constructor(
    device: GPUDevice,
    { params, particles, grid, format, maxParticles }: SurfaceSources,
  ) {
    this.#device = device;
    const { STORAGE, INDIRECT, COPY_DST, COPY_SRC } = GPUBufferUsage;
    this.buffer = device.createBuffer({
      label: 'surface particles',
      size: EMPTY.byteLength + (maxParticles + MOST_SPLIT * PIECES) * 4,
      usage: STORAGE | INDIRECT | COPY_DST | COPY_SRC,
    });
    this.#viewer = device.createBuffer({
      label: 'viewer',
      size: 16,
      usage: GPUBufferUsage.UNIFORM | COPY_DST,
    });
    this.#find = createStage(
      device,
      'find surface',
      [windowWgsl, format.wgsl, surfaceListWgsl, writeListWgsl, findSurfaceWgsl],
      [params, particles, grid, this.buffer, this.#viewer],
    );
  }

  /**
   * Loose particles up to `reach` from the camera are drawn in pieces. Both are in cells. Call before
   * submitting `step`.
   */
  setViewer(position: Vec3, reach: number): void {
    this.#device.queue.writeBuffer(this.#viewer, 0, new Float32Array([...position, reach]));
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
    this.#viewer.destroy();
  }
}

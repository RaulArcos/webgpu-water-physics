const BUFFERS = 4;

interface Source {
  readonly buffer: GPUBuffer;
  readonly size: number;
}

/**
 * Copies buffers back from the GPU in every frame. Each copy takes a few frames to arrive, so several
 * are on their way at once.
 */
export class Readback {
  readonly #sources: readonly Source[];
  readonly #free: GPUBuffer[];
  readonly #all: readonly GPUBuffer[];
  #recorded: GPUBuffer | null = null;

  /** The sources come back one after the other. */
  constructor(device: GPUDevice, label: string, sources: readonly Source[]) {
    this.#sources = sources;
    const size = sources.reduce((sum, source) => sum + source.size, 0);
    this.#all = Array.from({ length: BUFFERS }, () =>
      device.createBuffer({
        label: `${label} readback`,
        size,
        usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
      }),
    );
    this.#free = [...this.#all];
  }

  /** Records a copy, unless the GPU is so far behind that all buffers are on their way. */
  record(encoder: GPUCommandEncoder): void {
    this.#recorded ??= this.#free.pop() ?? null;
    if (!this.#recorded) return;
    let at = 0;
    for (const { buffer, size } of this.#sources) {
      encoder.copyBufferToBuffer(buffer, 0, this.#recorded, at, size);
      at += size;
    }
  }

  /** Call after submitting. `receive` gets the copy when it arrives, if there is one. */
  finish(receive: (data: Float32Array) => void): void {
    const buffer = this.#recorded;
    if (!buffer) return;
    this.#recorded = null;
    buffer.mapAsync(GPUMapMode.READ).then(
      () => {
        const data = new Float32Array(buffer.getMappedRange().slice(0));
        buffer.unmap();
        this.#free.push(buffer);
        receive(data);
      },
      // Mapping only fails when the buffer or device is destroyed, and then nobody needs the data.
      () => undefined,
    );
  }

  destroy(): void {
    for (const buffer of this.#all) buffer.destroy();
  }
}

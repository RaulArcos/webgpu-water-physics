/**
 * Land in an endless sea. The water needs it to know where there is no sea, so waves stop at the coast
 * and particles are only where there is water. It does not keep particles out of the land by itself:
 * that takes an extension that puts the same land into the tank, such as webgpu-solids-physics.
 */
export interface Seabed {
  /** Size in metres of the area around the middle that has land in it. Outside is open sea. */
  readonly width: number;
  readonly depth: number;
  /** Height of the land in metres above the floor of the tank. */
  height(x: number, z: number): number;
  /** How much of the swell gets here, from 0 behind a breakwater to 1 at sea. Always 1 if not given. */
  exposure?(x: number, z: number): number;
}

/** Metres that a pixel should cover, and the most pixels on each side. */
const PIXEL = 0.4;
const MOST_PIXELS = 1024;

/** The land as a picture seen from above: height in metres in red, exposure in green. */
export class SeabedMap {
  readonly texture: GPUTexture;
  /** Metres that a pixel covers. */
  readonly pixel: number;
  readonly #size: readonly [width: number, depth: number];
  readonly #device: GPUDevice;
  /** How it was at the start. */
  readonly #data: Float32Array<ArrayBuffer>;

  constructor(device: GPUDevice, seabed: Seabed | null) {
    const { width, depth } = seabed ?? { width: PIXEL, depth: PIXEL };
    this.pixel = Math.max(PIXEL, Math.max(width, depth) / MOST_PIXELS);
    const [columns, rows] = [Math.ceil(width / this.pixel), Math.ceil(depth / this.pixel)];
    this.#size = [columns * this.pixel, rows * this.pixel];
    this.texture = device.createTexture({
      label: 'seabed',
      size: [columns, rows],
      format: 'rg32float',
      // Extensions that change the land write to it.
      usage:
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.STORAGE_BINDING |
        GPUTextureUsage.COPY_DST,
    });
    const data = new Float32Array(columns * rows * 2);
    for (let row = 0; row < rows; row++) {
      for (let column = 0; column < columns; column++) {
        const x = (column + 0.5) * this.pixel - this.#size[0] / 2;
        const z = (row + 0.5) * this.pixel - this.#size[1] / 2;
        const start = (row * columns + column) * 2;
        data[start] = seabed?.height(x, z) ?? 0;
        data[start + 1] = seabed?.exposure?.(x, z) ?? 1;
      }
    }
    this.#device = device;
    this.#data = data;
    this.restore();
  }

  /** World position of the corner of the first pixel. */
  get corner(): readonly [x: number, z: number] {
    return [-this.#size[0] / 2, -this.#size[1] / 2];
  }

  /** Undoes everything that extensions did to the land. */
  restore(): void {
    const { width, height } = this.texture;
    const layout = { bytesPerRow: width * 8 };
    this.#device.queue.writeTexture({ texture: this.texture }, this.#data, layout, [width, height]);
  }

  /** Where a place is in the picture, in pixels. */
  pixelAt(x: number, z: number): readonly [number, number] {
    return [(x + this.#size[0] / 2) / this.pixel, (z + this.#size[1] / 2) / this.pixel];
  }

  destroy(): void {
    this.texture.destroy();
  }
}

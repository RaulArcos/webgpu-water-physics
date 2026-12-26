import { createRandom } from '../math/random';

const SIZE = 128;
/** Holes along one side of the texture. */
const HOLES = 9;

/**
 * Makes the texture of surface foam: a net of white threads around round holes. It repeats without
 * a seam and has mipmaps, so it does not flicker in the distance.
 */
export function createFoamLace(device: GPUDevice): GPUTexture {
  const levels = Math.log2(SIZE) + 1;
  const texture = device.createTexture({
    label: 'foam lace',
    size: [SIZE, SIZE],
    format: 'r8unorm',
    mipLevelCount: levels,
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  let pixels = drawLace();
  for (let mipLevel = 0, size = SIZE; mipLevel < levels; mipLevel++, size /= 2) {
    const data = Uint8Array.from(pixels, (value) => Math.round(value * 255));
    device.queue.writeTexture({ texture, mipLevel }, data, { bytesPerRow: size }, [size, size]);
    pixels = halve(pixels, size);
  }
  return texture;
}

/** 1 in the middle of the threads and 0 in the middle of the holes. */
function drawLace(): Float32Array {
  const random = createRandom(7);
  const centers = Array.from({ length: HOLES * HOLES }, () => [random(), random()] as const);
  const pixels = new Float32Array(SIZE * SIZE);
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const [nearest, second] = nearestCenters(centers, (x / SIZE) * HOLES, (y / SIZE) * HOLES);
      pixels[y * SIZE + x] = Math.min(1, Math.max(0, 1 - 1.4 * (second - nearest)));
    }
  }
  return pixels;
}

/** Distances to the two closest hole centres. There is one in every square, at a random place. */
function nearestCenters(
  centers: readonly (readonly [number, number])[],
  x: number,
  y: number,
): [nearest: number, second: number] {
  const wrap = (cell: number) => (cell + HOLES) % HOLES;
  let nearest = Infinity;
  let second = Infinity;
  for (let j = -1; j <= 1; j++) {
    for (let i = -1; i <= 1; i++) {
      const column = Math.floor(x) + i;
      const row = Math.floor(y) + j;
      const [offsetX, offsetY] = centers[wrap(row) * HOLES + wrap(column)]!;
      const distance = Math.hypot(column + offsetX - x, row + offsetY - y);
      if (distance < nearest) [nearest, second] = [distance, nearest];
      else if (distance < second) second = distance;
    }
  }
  return [nearest, second];
}

/** Averages every 2x2 pixels. */
function halve(pixels: Float32Array, size: number): Float32Array {
  const half = size / 2;
  const result = new Float32Array(Math.floor(half) ** 2);
  for (let y = 0; y < Math.floor(half); y++) {
    for (let x = 0; x < half; x++) {
      const i = 2 * (y * size + x);
      result[y * half + x] =
        (pixels[i]! + pixels[i + 1]! + pixels[i + size]! + pixels[i + size + 1]!) / 4;
    }
  }
  return result;
}

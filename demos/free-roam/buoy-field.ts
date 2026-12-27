import type { BoatCollider, SphereCollider, Vec3, Water } from 'webgpu-water-physics';
import { createBuoy, holdBuoy } from '../boat/buoy';

/** Metres. The sea is divided into squares of this size, with one buoy in each. */
const SQUARE = 13;
/** Squares on each side of the boat that get their buoy. */
const REACH = 2;
/** Together with the boat, this is less than the 16 solids that the engine allows. */
const MOST_BUOYS = 12;

interface Moored {
  readonly buoy: SphereCollider;
  readonly anchor: Vec3;
}

/**
 * Buoys all over an endless sea. Only those near the boat exist. The place of each follows from its
 * square, so it is still there when you come back.
 */
export class BuoyField {
  /** By square. */
  readonly #moored = new Map<string, Moored>();
  readonly #water: Water;
  readonly #waterDepth: number;

  constructor(water: Water, waterDepth: number) {
    this.#water = water;
    this.#waterDepth = waterDepth;
  }

  update(boat: BoatCollider): void {
    const wanted = this.#anchorsNear(boat.position);
    for (const [square, { buoy }] of this.#moored) {
      if (wanted.has(square)) continue;
      this.#water.colliders.splice(this.#water.colliders.indexOf(buoy), 1);
      this.#moored.delete(square);
    }
    for (const [square, anchor] of wanted) {
      if (this.#moored.has(square)) continue;
      const buoy = createBuoy(anchor);
      this.#water.colliders.push(buoy);
      this.#moored.set(square, { buoy, anchor });
    }
    for (const { buoy, anchor } of this.#moored.values()) holdBuoy(buoy, anchor, boat);
  }

  #anchorsNear([x, , z]: Vec3): Map<string, Vec3> {
    const column = Math.floor(x / SQUARE);
    const row = Math.floor(z / SQUARE);
    const found: { square: string; anchor: Vec3; distance: number }[] = [];
    for (let i = column - REACH; i <= column + REACH; i++) {
      for (let j = row - REACH; j <= row + REACH; j++) {
        const anchor: Vec3 = [
          (i + 0.15 + 0.7 * random(i, j)) * SQUARE,
          this.#waterDepth,
          (j + 0.15 + 0.7 * random(j, i + 0.5)) * SQUARE,
        ];
        const distance = Math.hypot(anchor[0] - x, anchor[2] - z);
        found.push({ square: `${i},${j}`, anchor, distance });
      }
    }
    found.sort((a, b) => a.distance - b.distance);
    return new Map(found.slice(0, MOST_BUOYS).map(({ square, anchor }) => [square, anchor]));
  }
}

/** The same number from 0 to 1 every time for the same square. */
function random(i: number, j: number): number {
  const value = Math.sin(i * 127.1 + j * 311.7) * 43758.5453;
  return value - Math.floor(value);
}

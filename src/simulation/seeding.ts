import type { Vec3 } from '../math/vec3';

/** Axis-aligned box in world space. */
export interface Box {
  readonly min: Vec3;
  readonly max: Vec3;
}

/** Offset from the lattice as a share of the spacing. Hides the grid pattern in the surface. */
const JITTER = 0.25;

/**
 * Fills a box with particles at rest density. Returns packed xyz positions. Where the box is no exact
 * multiple of the spacing, the rows are a little further apart. Leaving the rest of it empty would put
 * a slot into the sea, along the side where one window of particles meets the next.
 */
export function fillBox(box: Box, spacing: number, random: () => number): Float32Array {
  // The epsilon keeps exact multiples of the spacing from losing a layer to rounding.
  const count = (axis: 0 | 1 | 2) =>
    Math.max(0, Math.floor((box.max[axis] - box.min[axis]) / spacing + 1e-6));
  const [nx, ny, nz] = [count(0), count(1), count(2)];
  const across = (axis: 0 | 2, n: number) => (box.max[axis] - box.min[axis]) / Math.max(n, 1);
  const [stepX, stepZ] = [across(0, nx), across(2, nz)];
  const positions = new Float32Array(nx * ny * nz * 3);
  const jitter = () => 0.5 + (random() - 0.5) * JITTER;

  let i = 0;
  for (let y = 0; y < ny; y++) {
    for (let z = 0; z < nz; z++) {
      for (let x = 0; x < nx; x++) {
        positions[i++] = box.min[0] + (x + jitter()) * stepX;
        positions[i++] = box.min[1] + (y + jitter()) * spacing;
        positions[i++] = box.min[2] + (z + jitter()) * stepZ;
      }
    }
  }
  return positions;
}

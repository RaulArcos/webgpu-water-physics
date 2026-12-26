import { add, scale, type Vec3 } from './vec3';

export interface Ray {
  readonly origin: Vec3;
  /** Unit length. */
  readonly direction: Vec3;
}

export const pointAt = (ray: Ray, distance: number): Vec3 =>
  add(ray.origin, scale(ray.direction, distance));

/** Whether the ray passes through an axis-aligned box in front of its origin. */
export function hitsBox(ray: Ray, min: Vec3, max: Vec3): boolean {
  let near = 0;
  let far = Infinity;
  for (const axis of [0, 1, 2] as const) {
    const inverse = 1 / ray.direction[axis];
    const a = (min[axis] - ray.origin[axis]) * inverse;
    const b = (max[axis] - ray.origin[axis]) * inverse;
    near = Math.max(near, Math.min(a, b));
    far = Math.min(far, Math.max(a, b));
  }
  return near <= far;
}

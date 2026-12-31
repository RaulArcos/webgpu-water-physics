import { cross, dot, normalize, subtract, type Vec3 } from './vec3';

/** Column-major 4x4 matrix, as WGSL expects. */
export type Mat4 = readonly number[];

/** Right-handed perspective projection with WebGPU's 0 to 1 depth range. */
export function perspective(fovY: number, aspect: number, near: number, far: number): Mat4 {
  const f = 1 / Math.tan(fovY / 2);
  const depth = far / (near - far);
  return [f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, depth, -1, 0, 0, near * depth, 0];
}

/** World to view transform for a camera at `eye` looking at `target`. */
export function lookAt(eye: Vec3, target: Vec3, upwards: Vec3 = [0, 1, 0]): Mat4 {
  const back = normalize(subtract(eye, target));
  const right = normalize(cross(upwards, back));
  const up = cross(back, right);
  // prettier-ignore
  return [
    right[0], up[0], back[0], 0,
    right[1], up[1], back[1], 0,
    right[2], up[2], back[2], 0,
    -dot(right, eye), -dot(up, eye), -dot(back, eye), 1,
  ];
}

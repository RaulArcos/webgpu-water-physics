import { add, cross, normalize, scale, type Vec3 } from './vec3';

/** Unit quaternion, with the real part last. */
export type Quaternion = readonly [x: number, y: number, z: number, w: number];

export const NO_ROTATION: Quaternion = [0, 0, 0, 1];

/** Rotation around `axis`, counterclockwise when the axis points at you. */
export function rotationAround(axis: Vec3, degrees: number): Quaternion {
  const half = (degrees * Math.PI) / 360;
  const [x, y, z] = normalize(axis);
  const s = Math.sin(half);
  return [x * s, y * s, z * s, Math.cos(half)];
}

/** The rotation that turns by `b` first and then by `a`. */
export function multiply(a: Quaternion, b: Quaternion): Quaternion {
  const [ax, ay, az, aw] = a;
  const [bx, by, bz, bw] = b;
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ];
}

/** The rotation that undoes `rotation`. */
export const reversed = ([x, y, z, w]: Quaternion): Quaternion => [-x, -y, -z, w];

/** Turns `v` by `rotation`. */
export function rotateVector([x, y, z, w]: Quaternion, v: Vec3): Vec3 {
  const axis: Vec3 = [x, y, z];
  const t = scale(cross(axis, v), 2);
  return add(add(v, scale(t, w)), cross(axis, t));
}

/** Angular velocity in radians per second that turns `from` into `to` in `seconds`. */
export function angularVelocity(from: Quaternion, to: Quaternion, seconds: number): Vec3 {
  if (seconds <= 0) return [0, 0, 0];
  const [ax, ay, az, aw] = to;
  const [bx, by, bz, bw] = [-from[0], -from[1], -from[2], from[3]];
  const x = aw * bx + ax * bw + ay * bz - az * by;
  const y = aw * by - ax * bz + ay * bw + az * bx;
  const z = aw * bz + ax * by - ay * bx + az * bw;
  const w = aw * bw - ax * bx - ay * by - az * bz;
  const sine = Math.hypot(x, y, z);
  if (sine < 1e-9) return [0, 0, 0];
  // q and -q are the same rotation. Take the short way round.
  const angle = 2 * Math.atan2(sine, Math.abs(w)) * Math.sign(w || 1);
  const k = angle / sine / seconds;
  return [x * k, y * k, z * k];
}

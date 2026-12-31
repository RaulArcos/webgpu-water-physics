import { multiply, NO_ROTATION, rotationAround, type Quaternion } from '../math/quaternion';
import { add, length, scale, type Vec3 } from '../math/vec3';

/** How a solid moves, as the GPU worked it out. */
export interface Motion {
  /** Metres per second. */
  readonly velocity: Vec3;
  /** Radians per second around the world axes. */
  readonly spin: Vec3;
}

export interface Pose {
  readonly position: Vec3;
  readonly rotation: Quaternion;
}

/** A motion, and the simulated second at which it was true. */
export interface Sighting {
  readonly motion: Motion;
  readonly time: number;
}

/** Seconds that a motion is trusted for. After that, the solid could be anywhere. */
const LONGEST_GUESS = 0.15;

/** Where something is at a later moment if it goes on like when it was last seen. */
export function poseAt(
  { position, rotation = NO_ROTATION }: { readonly position: Vec3; readonly rotation?: Quaternion },
  { motion, time }: Sighting,
  at: number,
): Pose {
  const seconds = Math.min(Math.max(at - time, 0), LONGEST_GUESS);
  const turn = scale(motion.spin, seconds);
  const angle = length(turn);
  return {
    position: add(position, scale(motion.velocity, seconds)),
    rotation:
      angle < 1e-6 ? rotation : multiply(rotationAround(turn, (angle * 180) / Math.PI), rotation),
  };
}

import { rotateVector, type BoatCollider } from 'webgpu-water-physics';

/** Seconds. Poses come back from the GPU unevenly, so speeds are averaged over about this long. */
const SMOOTHING = 0.08;
/** Metres in one frame. A longer step means that the scene was restarted. */
const MAX_STEP = 0.5;

/** Works out how a boat moves from its changing pose. */
export class BoatMotion {
  /** Radians, seen from above. 0 is +x, and growing turns left. */
  heading = 0;
  /** Radians per second. */
  turnRate = 0;
  /** m/s towards the boat's left side. */
  sideSpeed = 0;
  #velocityX = 0;
  #velocityZ = 0;
  #previous: { x: number; z: number; heading: number } | null = null;

  update(boat: BoatCollider, elapsed: number): void {
    const [x, , z] = boat.position;
    const [bowX, , bowZ] = rotateVector(boat.rotation ?? [0, 0, 0, 1], [1, 0, 0]);
    this.heading = Math.atan2(-bowZ, bowX);

    const last = this.#previous;
    this.#previous = { x, z, heading: this.heading };
    if (!last || Math.hypot(x - last.x, z - last.z) > MAX_STEP) {
      this.turnRate = this.sideSpeed = this.#velocityX = this.#velocityZ = 0;
      return;
    }
    const follow = 1 - Math.exp(-elapsed / SMOOTHING);
    this.turnRate += (wrapAngle(this.heading - last.heading) / elapsed - this.turnRate) * follow;
    this.#velocityX += ((x - last.x) / elapsed - this.#velocityX) * follow;
    this.#velocityZ += ((z - last.z) / elapsed - this.#velocityZ) * follow;
    this.sideSpeed =
      -this.#velocityX * Math.sin(this.heading) - this.#velocityZ * Math.cos(this.heading);
  }
}

const wrapAngle = (angle: number) => Math.atan2(Math.sin(angle), Math.cos(angle));

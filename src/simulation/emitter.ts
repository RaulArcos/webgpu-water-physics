import { add, cross, length, normalize, scale, type Vec3 } from '../math/vec3';

/** A round nozzle that pours water into the tank. */
export interface Emitter {
  /** Centre of the nozzle. */
  position: Vec3;
  /** Direction and speed of the jet, in m/s. */
  velocity: Vec3;
  /** Nozzle radius in metres. */
  radius: number;
  /** Set to false to close the tap. */
  enabled?: boolean;
}

const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

/** Turns a continuous flow into whole particles, carrying the remainder between frames. */
export class EmitterFlow {
  #state = new WeakMap<Emitter, { remainder: number; emitted: number }>();

  /** Packed xyz positions of the particles that left the nozzle during `elapsed` seconds. */
  emit(emitter: Emitter, elapsed: number, spacing: number): Float32Array {
    const speed = length(emitter.velocity);
    if (emitter.enabled === false || speed === 0) return new Float32Array(0);

    const state = this.#state.get(emitter) ?? { remainder: 0, emitted: 0 };
    this.#state.set(emitter, state);

    const travelled = speed * elapsed;
    const exact = (Math.PI * emitter.radius ** 2 * travelled) / spacing ** 3 + state.remainder;
    const count = Math.floor(exact);
    state.remainder = exact - count;

    const axis = normalize(emitter.velocity);
    const side = normalize(cross(axis, Math.abs(axis[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]));
    const up = cross(side, axis);

    const positions = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      // A sunflower spiral covers the disc evenly, unlike independent random points.
      const n = state.emitted++;
      const angle = n * GOLDEN_ANGLE;
      const distance = emitter.radius * Math.sqrt((n * 0.754877666) % 1);
      const along = ((i + 0.5) / count) * travelled;
      const offset = add(
        scale(axis, along),
        add(scale(side, Math.cos(angle) * distance), scale(up, Math.sin(angle) * distance)),
      );
      positions.set(add(emitter.position, offset), i * 3);
    }
    return positions;
  }
}

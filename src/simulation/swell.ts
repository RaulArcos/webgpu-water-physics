import { StructArray } from '../gpu/struct';
import type { Vec3 } from '../math/vec3';
import type { SimulationConfig } from './config';
import { MAX_SWELLS, SwellLayout } from './layouts';

/** Waves that cross the whole sea in one direction, as if they came from far away. */
export interface Swell {
  /** Metres from trough to crest. */
  readonly height: number;
  /** Metres from one crest to the next. Longer waves travel faster. */
  readonly length: number;
  /** Where the waves go, along x and z. Its length does not matter. */
  readonly direction: readonly [x: number, z: number];
}

export interface SwellMoment {
  /** Seconds. */
  readonly time: number;
  /** World position of the corner of the tank. */
  readonly corner: Vec3;
  /** Metres of water at rest. */
  readonly depth: number;
  /** m/s² */
  readonly gravity: number;
}

/**
 * Packs waves for swell.wgsl, in solver units.
 *
 * The phase at the corner of the tank is worked out here with 64 bits, so waves stay in place however
 * far the tank has travelled.
 */
export function packSwells(
  swells: readonly Swell[],
  { cellSize, timeStep }: SimulationConfig,
  { time, corner, depth, gravity }: SwellMoment,
): ArrayBuffer {
  const data = new StructArray(SwellLayout, MAX_SWELLS);
  swells.slice(0, MAX_SWELLS).forEach(({ height, length, direction }, index) => {
    const size = Math.hypot(...direction);
    if (!(height > 0 && length > 0 && size > 0)) return;
    const x = direction[0] / size;
    const z = direction[1] / size;
    const number = (2 * Math.PI) / length;
    // How fast waves of this length travel over water of this depth.
    const frequency = Math.sqrt(Math.max(gravity, 0) * number * Math.tanh(number * depth));
    const phase = number * (x * corner[0] + z * corner[2]) - frequency * time;
    data.set(index, {
      slope: [x * number * cellSize, z * number * cellSize],
      phase: phase % (2 * Math.PI),
      frequency: frequency * timeStep,
      amplitude: height / 2 / cellSize,
      steepness: (number * height) / 2,
    });
  });
  return data.data;
}

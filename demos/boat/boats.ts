import type { BoatCollider, BoatModel, Vec3 } from 'webgpu-water-physics';

/** A boat to pick, and how it handles. */
export interface BoatType {
  readonly model: BoatModel;
  /** Metres. See `BoatCollider`. */
  readonly size: Vec3;
  /** kg/m³ */
  readonly density: number;
  readonly color: string;
  /** Engine thrust in newtons at normal speed. */
  readonly thrust: number;
  /** An outboard motor turns the whole propeller. */
  readonly steering: 'rudder' | 'outboard';
  /** Two are side by side, with a rudder behind each. */
  readonly propellers: 1 | 2;
  /** Metres. */
  readonly propellerRadius: number;
  /** m² of all rudders together. */
  readonly rudderArea: number;
  /** m² */
  readonly keelArea: number;
}

/** By the value of their `[data-boat]` button. */
export const BOATS: Readonly<Record<string, BoatType>> = {
  dinghy: {
    model: 'dinghy',
    size: [1.1, 0.52, 0.5],
    density: 460,
    color: '#a5402d',
    thrust: 160,
    steering: 'outboard',
    propellers: 1,
    propellerRadius: 0.13,
    rudderArea: 0,
    keelArea: 0.02,
  },
  workboat: {
    model: 'workboat',
    size: [1.6, 0.66, 0.62],
    density: 500,
    color: '#1f4e6b',
    thrust: 330,
    steering: 'rudder',
    propellers: 1,
    propellerRadius: 0.18,
    rudderArea: 0.08,
    keelArea: 0.03,
  },
  freighter: {
    model: 'freighter',
    size: [2.8, 0.8, 0.92],
    // Lighter than the others, so that rough waves do not flood its deck and pull it under.
    density: 320,
    color: '#2b3a42',
    thrust: 640,
    steering: 'rudder',
    propellers: 2,
    propellerRadius: 0.15,
    rudderArea: 0.13,
    keelArea: 0.06,
  },
};

/** How high the middle of a boat floats above the water, relative to its height. */
const RISE = 0.18;

export function createBoat(
  { model, size, density, color }: BoatType,
  [x, waterLevel, z]: Vec3,
  heading = 0,
): BoatCollider {
  return {
    shape: 'boat',
    model,
    position: [x, waterLevel + RISE * size[1], z],
    rotation: [0, Math.sin(heading / 2), 0, Math.cos(heading / 2)],
    size,
    density,
    color,
  };
}

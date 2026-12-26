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
  /** Radians per second with the rudder hard over. */
  readonly turnRate: number;
}

/** By the value of their `[data-boat]` button. */
export const BOATS: Readonly<Record<string, BoatType>> = {
  dinghy: {
    model: 'dinghy',
    size: [1.1, 0.52, 0.5],
    density: 400,
    color: '#a5402d',
    thrust: 95,
    turnRate: 2.4,
  },
  workboat: {
    model: 'workboat',
    size: [1.6, 0.66, 0.62],
    density: 420,
    color: '#1f4e6b',
    thrust: 220,
    turnRate: 1.8,
  },
  freighter: {
    model: 'freighter',
    size: [2.8, 0.8, 0.92],
    // Light, so that rough waves do not flood its deck and pull it under.
    density: 240,
    color: '#2b3a42',
    thrust: 300,
    turnRate: 0.9,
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

import type { Vec3 } from '../math/vec3';
import { parseColor } from './color';

/** Colors are `#rgb` or `#rrggbb`. */
export interface AppearanceOptions {
  /** Color of white light after passing through `clarity` metres of water. */
  waterColor?: string;
  /** Metres of water needed to reach `waterColor`. Lower values look murkier. */
  clarity?: number;
  /** Color of the tiled floor, or `null` for no floor. */
  floorColor?: string | null;
  colliderColor?: string;
  /** `transparent` lets the page show through the canvas. */
  background?: string;
}

/** Appearance in the linear units the shaders use. */
export interface ResolvedAppearance {
  readonly absorption: Vec3;
  readonly scatter: Vec3;
  readonly floor: Vec3 | null;
  readonly solid: Vec3;
  readonly background: readonly [number, number, number, number];
}

/** Share of the water color that it gives off itself, from light bouncing around inside. */
const SCATTER_STRENGTH = 0.3;

export function resolveAppearance(
  options: AppearanceOptions,
  tankHeight: number,
): ResolvedAppearance {
  const {
    waterColor = '#5aa9b8',
    clarity = tankHeight * 0.6,
    floorColor = '#d3dcdb',
    colliderColor = '#e2572b',
    background = 'transparent',
  } = options;
  const water = parseColor(waterColor);
  // Beer-Lambert: transmitted = exp(-absorption * distance), solved for absorption.
  const absorb = (channel: number) => -Math.log(Math.max(channel, 1e-3)) / clarity;
  return {
    absorption: [absorb(water[0]), absorb(water[1]), absorb(water[2])],
    scatter: [
      water[0] * SCATTER_STRENGTH,
      water[1] * SCATTER_STRENGTH,
      water[2] * SCATTER_STRENGTH,
    ],
    floor: floorColor === null ? null : parseColor(floorColor),
    solid: parseColor(colliderColor),
    background: background === 'transparent' ? [0, 0, 0, 0] : [...parseColor(background), 1],
  };
}

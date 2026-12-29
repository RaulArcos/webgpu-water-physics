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
  /**
   * Metres of still water to draw between the simulated water and the floor. Costs next to nothing, and
   * is meant for things that float: solids still stop where the simulated water ends.
   */
  floorDepth?: number;
  colliderColor?: string;
  /** How white the foam and spray are. 1 is normal and 0 turns them off. */
  foam?: number;
  /**
   * How much faster than usual water has to be to foam. Defaults to 1, which suits scenes of a few
   * metres. Waves around something n times as large are √n times as fast.
   */
  foamSpeed?: number;
  /** `transparent` lets the page show through the canvas, and `sky` draws what the water reflects. */
  background?: string;
  /**
   * Metres at which things have mostly faded into the background, or 0 for never. By default, only an
   * `endless` sea has haze, just enough to hide where it stops.
   */
  haze?: number;
}

/** Appearance in the linear units the shaders use. */
export interface ResolvedAppearance {
  readonly absorption: Vec3;
  readonly scatter: Vec3;
  readonly floor: Vec3 | null;
  readonly floorDepth: number;
  readonly solid: Vec3;
  readonly foam: number;
  readonly foamSpeed: number;
  readonly background: readonly [number, number, number, number];
  readonly showsSky: boolean;
  /** Null to leave it to the renderer. */
  readonly haze: number | null;
}

/** Share of the water color that it gives off itself, from light bouncing around inside. */
const SCATTER_STRENGTH = 0.3;

export function resolveAppearance(
  options: AppearanceOptions,
  tankHeight: number,
): ResolvedAppearance {
  const {
    waterColor = '#5aa9b8',
    clarity = tankHeight * 1.8,
    floorColor = '#d3dcdb',
    floorDepth = 0,
    colliderColor = '#e2572b',
    foam = 1,
    foamSpeed = 1,
    background = 'transparent',
    haze,
  } = options;
  const hasColor = background !== 'transparent' && background !== 'sky';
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
    floorDepth: Math.max(floorDepth, 0),
    solid: parseColor(colliderColor),
    foam: Math.max(foam, 0),
    foamSpeed: Math.max(foamSpeed, 0.01),
    background: hasColor ? [...parseColor(background), 1] : [0, 0, 0, 0],
    showsSky: background === 'sky',
    haze: haze === undefined ? null : Math.max(haze, 0),
  };
}

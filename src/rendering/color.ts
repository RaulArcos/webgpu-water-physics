import { WaterError } from '../errors';
import type { Vec3 } from '../math/vec3';

/** Converts `#rgb` or `#rrggbb` to linear RGB, the space all lighting is done in. */
export function parseColor(hex: string): Vec3 {
  const digits = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex)?.[1];
  if (!digits) {
    throw new WaterError('invalid-option', `"${hex}" is not a #rgb or #rrggbb color`);
  }
  const full = digits.length === 3 ? digits.replace(/./g, '$&$&') : digits;
  const channel = (start: number) => {
    const srgb = parseInt(full.slice(start, start + 2), 16) / 255;
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  };
  return [channel(0), channel(2), channel(4)];
}

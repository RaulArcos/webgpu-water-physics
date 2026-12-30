import { WaterError } from './errors';

/**
 * Ways to make the water faster. Each one works on its own. The ones in `LivePerformanceOptions` can
 * also be changed while the water runs, with `water.setPerformance()`.
 */
export interface PerformanceOptions extends LivePerformanceOptions {
  /** Where the options that are not given come from. */
  preset?: PerformancePreset;
  /**
   * Length of a physics step, as the number of grid cells a pressure wave may cross in it. Longer
   * steps mean fewer of them. From 0.1 to 0.7, where the water gets close to unstable.
   */
  stepSize?: number;
  /**
   * Deepest water to expect: the height of the tank, the depth of the water at the start, or a
   * number of metres. Shallower allows longer steps. Water deeper than this gets squashed.
   */
  maxWaterDepth?: 'tank' | 'water' | number;
  /** Store particles in 48 instead of 80 bytes, with less precise velocity gradients. */
  compactParticles?: boolean;
  /**
   * Let every particle also carry how the flow around it twists, in 16 more bytes. Swirls and wakes then last
   * several times longer.
   */
  keepSwirls?: boolean;
  /** Most foam particles to keep. */
  maxFoam?: number;
  /** Keep a list of the foam that exists, instead of going through all of `maxFoam` every frame. */
  liveFoamOnly?: boolean;
  /**
   * How many ripples to simulate along each side of a grid cell, on top of the water. They only change how it
   * looks. From 0, which is none, to 8.
   */
  rippleDetail?: number;
}

export interface LivePerformanceOptions {
  /** Frames between sorting the particles by position, which speeds up memory access. 0 is never. */
  sortInterval?: number;
  /** Do not draw particles that are surrounded by water. */
  skipHiddenParticles?: boolean;
  /**
   * Close to the camera, where loose particles would be more pixels wide than this, each is drawn as 8 smaller
   * drops that follow the flow. 0 is never. Needs `skipHiddenParticles`.
   */
  largestDrop?: number;
  /** Draw everything slightly ahead, to hide that a frame rarely fits a whole number of steps. */
  smoothMotion?: boolean;
  /** Resolution of the water surface relative to the canvas, from 0.25 to 1. */
  surfaceScale?: number;
  /** Frames between updates of the light patterns on the floor. 1 is every frame. */
  causticsInterval?: number;
  /** Reflect boats, machines and the shore in the water, and not only the sky. */
  reflections?: boolean;
  /** Lower the resolution of the canvas when the frame rate is below this. 0 is never. */
  targetFps?: number;
  /** Lowest canvas pixels per CSS pixel that `targetFps` may go to. */
  minPixelRatio?: number;
}

/**
 * - `quality`: nothing that could change how the water looks or moves.
 * - `balanced`: the same, plus what is hard to notice.
 * - `speed`: everything, for phones and slow GPUs.
 */
export type PerformancePreset = 'quality' | 'balanced' | 'speed';

export type ResolvedPerformance = Required<Omit<PerformanceOptions, 'preset'>>;

const QUALITY: ResolvedPerformance = {
  stepSize: 0.5,
  maxWaterDepth: 'tank',
  compactParticles: false,
  keepSwirls: true,
  maxFoam: 2 ** 18,
  liveFoamOnly: true,
  rippleDetail: 4,
  sortInterval: 16,
  skipHiddenParticles: true,
  largestDrop: 6,
  smoothMotion: true,
  surfaceScale: 1,
  causticsInterval: 1,
  reflections: true,
  targetFps: 0,
  minPixelRatio: 0.75,
};

const BALANCED: ResolvedPerformance = {
  ...QUALITY,
  stepSize: 0.6,
  compactParticles: true,
  causticsInterval: 2,
};

const PRESETS: Record<PerformancePreset, ResolvedPerformance> = {
  quality: QUALITY,
  balanced: BALANCED,
  speed: {
    ...BALANCED,
    stepSize: 0.65,
    maxWaterDepth: 'water',
    maxFoam: 2 ** 15,
    keepSwirls: false,
    surfaceScale: 0.5,
    reflections: false,
    targetFps: 30,
  },
};

const RANGES = {
  stepSize: [0.1, 0.7],
  maxFoam: [1, 2 ** 22],
  rippleDetail: [0, 8],
  sortInterval: [0, Infinity],
  surfaceScale: [0.25, 1],
  largestDrop: [0, Infinity],
  causticsInterval: [1, Infinity],
  targetFps: [0, Infinity],
  minPixelRatio: [0.1, Infinity],
} as const;

export function resolvePerformance(
  options: PerformancePreset | PerformanceOptions = {},
): ResolvedPerformance {
  const { preset = 'quality', ...overrides } =
    typeof options === 'string' ? { preset: options } : options;
  if (!(preset in PRESETS)) {
    throw new WaterError('invalid-option', `Unknown performance preset "${String(preset)}"`);
  }
  return overridePerformance(PRESETS[preset], overrides);
}

/** `base` with the given options replaced. Options that are undefined are left alone. */
export function overridePerformance(
  base: ResolvedPerformance,
  overrides: Omit<PerformanceOptions, 'preset'>,
): ResolvedPerformance {
  const given = Object.entries(overrides).filter(([, value]) => value !== undefined);
  const result = { ...base, ...(Object.fromEntries(given) as Partial<ResolvedPerformance>) };
  for (const [name, [low, high]] of Object.entries(RANGES)) {
    const value = result[name as keyof typeof RANGES];
    if (!(value >= low && value <= high)) {
      throw new WaterError('invalid-option', `${name} must be between ${low} and ${high}`);
    }
  }
  if (typeof result.maxWaterDepth === 'number' && !(result.maxWaterDepth > 0)) {
    throw new WaterError('invalid-option', 'maxWaterDepth must be greater than 0');
  }
  return result;
}

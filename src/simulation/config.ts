import { WaterError } from '../errors';
import { length, scale, type Vec3 } from '../math/vec3';

/** Tank dimensions in metres. */
export interface TankSize {
  readonly width: number;
  readonly height: number;
  readonly depth: number;
}

export type Quality = 'low' | 'medium' | 'high' | 'ultra';

/** Number of grid cells the tank is divided into. Cost grows a little faster than this. */
export const QUALITY_CELLS: Record<Quality, number> = {
  low: 40_000,
  medium: 90_000,
  high: 200_000,
  ultra: 400_000,
};

/** Thinnest tank the solver accepts, in cells. */
const MIN_CELLS = 4;
/** Narrowest edge between particles and sea that hides the seam. */
const MIN_EDGE_CELLS = 3;
/** Least sea on each side of the window in an endless sea. Leaves room to move and to calm waves. */
const MIN_ENDLESS_MARGIN_CELLS = 40;

/** Particles in a cell of undisturbed water. */
export const PARTICLES_PER_CELL = 4;

/** Exponent of the Tait equation of state, the usual choice for water. */
const TAIT_EXPONENT = 7;

/**
 * Real water is nearly incompressible, which would need tiny timesteps. We use the slowest speed
 * of sound that still keeps the deepest water from visibly squashing: this many times sqrt(g * depth).
 */
const SOUND_SPEED_FACTOR = 2.5;

/** Results stay the same up to 0.7 in our dam break and still pool. See `PerformanceOptions`. */
const DEFAULT_STEP_SIZE = 0.5;

/** Most particles one compute dispatch can cover: 65535 workgroups of 64. */
const DISPATCH_LIMIT = 65_535 * 64;

const REFERENCE_GRAVITY = 9.81;

/** Time for a particle's tracked density to settle on the measured one. */
const DENSITY_CORRECTION_SECONDS = 0.05;

export interface SimulationOptions {
  readonly tank: TankSize;
  /** Number of grid cells to divide the tank into. */
  readonly cells: number;
  /** m/s² */
  readonly gravity: Vec3;
  /** Kinematic viscosity in m²/s. */
  readonly viscosity: number;
  /** Largest share of the tank that water can fill, 0 to 1. */
  readonly maxFill: number;
  /** Joins the two ends of the tank along x, so water can stream through it. */
  readonly isLooped?: boolean;
  /** Cells a pressure wave may cross per substep. */
  readonly stepSize?: number;
  /** Deepest water to expect, in metres. The height of the tank if not given. */
  readonly maxWaterDepth?: number;
  /** Fill only part of the tank with particles, and the rest with a flat sea. */
  readonly window?: WindowOptions;
  /** Lets the tank travel with the window through a sea without walls. Needs `window`. */
  readonly isEndless?: boolean;
}

/** In metres. */
export interface WindowOptions {
  readonly width: number;
  readonly depth: number;
  /** How wide the edge is over which the particles blend into the sea. */
  readonly edge: number;
}

/** Everything the solver needs, derived once from physical units. */
export interface SimulationConfig {
  /** The requested size rounded to whole cells, since walls have to lie on cell boundaries. */
  readonly tank: TankSize;
  /** World position of the tank corner with the lowest coordinates. */
  readonly tankOrigin: Vec3;
  /** Metres. */
  readonly cellSize: number;
  /** Distance between neighbouring particles at rest, in metres. */
  readonly particleSpacing: number;
  /** Seconds. */
  readonly timeStep: number;
  /** Size of the grid that the particles move in. */
  readonly gridSize: Vec3;
  /** Size of the whole tank in cells. Larger than the grid if there is a sea. */
  readonly worldSize: Vec3;
  /** Null if the grid covers the whole tank. Otherwise in cells. */
  readonly sea: { readonly edgeWidth: number; readonly isEndless: boolean } | null;
  readonly maxParticles: number;
  /** Kinematic viscosity at the start, in m²/s. */
  readonly viscosity: number;
  /** The remaining values are in solver units: cells and substeps. */
  readonly stiffness: number;
  readonly densityCorrection: number;
  readonly isLooped: boolean;
}

export function createSimulationConfig(options: SimulationOptions): SimulationConfig {
  const { tank: requested, cells: cellBudget, gravity, viscosity, maxFill } = options;
  requirePositive('tank.width', requested.width);
  requirePositive('tank.height', requested.height);
  requirePositive('tank.depth', requested.depth);
  requirePositive('cells', cellBudget);
  if (!(maxFill > 0 && maxFill <= 1)) {
    throw new WaterError('invalid-option', 'maxFill must be greater than 0 and at most 1');
  }
  if (!(viscosity >= 0)) {
    throw new WaterError('invalid-option', 'viscosity cannot be negative');
  }

  const { window, stepSize = DEFAULT_STEP_SIZE } = options;
  if (window) {
    requirePositive('detailArea.width', window.width);
    requirePositive('detailArea.depth', window.depth);
    requirePositive('detailArea.edge', window.edge);
  }
  const covered = {
    width: Math.min(window?.width ?? Infinity, requested.width),
    depth: Math.min(window?.depth ?? Infinity, requested.depth),
  };

  const volume = covered.width * requested.height * covered.depth;
  const cellSize = Math.cbrt(volume / cellBudget);
  const cells = (size: number) => Math.max(MIN_CELLS, Math.round(size / cellSize));
  const gridSize: Vec3 = [cells(covered.width), cells(requested.height), cells(covered.depth)];
  const isEndless = window !== undefined && (options.isEndless ?? false);
  const margin = isEndless ? 2 * MIN_ENDLESS_MARGIN_CELLS : 0;
  const worldSize: Vec3 = [
    Math.max(cells(requested.width), gridSize[0] + margin),
    gridSize[1],
    Math.max(cells(requested.depth), gridSize[2] + margin),
  ];
  const [width, height, depth] = scale(worldSize, cellSize);
  const tank: TankSize = { width, height, depth };

  const gravityStrength = Math.max(length(gravity), REFERENCE_GRAVITY);
  const waterDepth = Math.min(options.maxWaterDepth ?? tank.height, tank.height);
  requirePositive('maxWaterDepth', waterDepth);
  const soundSpeed = SOUND_SPEED_FACTOR * Math.sqrt(gravityStrength * waterDepth);
  const timeStep = (stepSize * cellSize) / soundSpeed;

  return {
    tank,
    tankOrigin: [-tank.width / 2, 0, -tank.depth / 2],
    cellSize,
    particleSpacing: cellSize / Math.cbrt(PARTICLES_PER_CELL),
    timeStep,
    gridSize,
    worldSize,
    sea: window
      ? {
          edgeWidth: Math.max(window.edge / cellSize, MIN_EDGE_CELLS),
          isEndless,
        }
      : null,
    maxParticles: Math.min(
      Math.ceil(gridSize[0] * gridSize[1] * gridSize[2] * PARTICLES_PER_CELL * maxFill),
      DISPATCH_LIMIT,
    ),
    stiffness: (PARTICLES_PER_CELL * stepSize ** 2) / TAIT_EXPONENT,
    viscosity,
    isLooped: options.isLooped ?? false,
    densityCorrection: 1 - Math.exp(-timeStep / DENSITY_CORRECTION_SECONDS),
  };
}

/**
 * Height of a column of water that would be `depth` cells high without any weight on it. `gravity` is
 * in cells per substep². This is the equation of state, integrated from the surface to the floor.
 */
export function squashedDepth(
  { stiffness }: SimulationConfig,
  depth: number,
  gravity: number,
): number {
  const load = (PARTICLES_PER_CELL * gravity) / stiffness;
  if (load <= 0) return depth;
  const power = 1 - 1 / TAIT_EXPONENT;
  return ((1 + load * depth) ** power - 1) / (load * power);
}

export function worldToGrid(config: SimulationConfig, p: Vec3): Vec3 {
  const { tankOrigin: o, cellSize } = config;
  return [(p[0] - o[0]) / cellSize, (p[1] - o[1]) / cellSize, (p[2] - o[2]) / cellSize];
}

function requirePositive(name: string, value: number): void {
  if (!(value > 0 && Number.isFinite(value))) {
    throw new WaterError('invalid-option', `${name} must be a positive number`);
  }
}

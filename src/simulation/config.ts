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

/** Particles in a cell of undisturbed water. */
export const PARTICLES_PER_CELL = 4;

/** Exponent of the Tait equation of state, the usual choice for water. */
const TAIT_EXPONENT = 7;

/**
 * Real water is nearly incompressible, which would need tiny timesteps. We use the slowest speed
 * of sound that still keeps a full tank from visibly squashing: this many times sqrt(g * height).
 */
const SOUND_SPEED_FACTOR = 2.5;

/**
 * Cells a pressure wave may cross per substep. Higher is faster. Results stay the same up to 0.7 in
 * our dam break and still pool, and this leaves a margin for harder cases.
 */
const COURANT_NUMBER = 0.5;

/** Most particles one compute dispatch can cover: 65535 workgroups of 64. */
const DISPATCH_LIMIT = 65_535 * 64;

const REFERENCE_GRAVITY = 9.81;
const FOAM_LIFETIME_SECONDS = 0.7;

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
  readonly gridSize: Vec3;
  readonly maxParticles: number;
  /** Kinematic viscosity at the start, in m²/s. */
  readonly viscosity: number;
  /** The remaining values are in solver units: cells and substeps. */
  readonly soundSpeed: number;
  readonly stiffness: number;
  readonly foamDecay: number;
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

  const volume = requested.width * requested.height * requested.depth;
  const cellSize = Math.cbrt(volume / cellBudget);
  const cells = (size: number) => Math.max(MIN_CELLS, Math.round(size / cellSize));
  const gridSize: Vec3 = [cells(requested.width), cells(requested.height), cells(requested.depth)];
  const [width, height, depth] = scale(gridSize, cellSize);
  const tank: TankSize = { width, height, depth };

  const gravityStrength = Math.max(length(gravity), REFERENCE_GRAVITY);
  const soundSpeed = SOUND_SPEED_FACTOR * Math.sqrt(gravityStrength * tank.height);
  const timeStep = (COURANT_NUMBER * cellSize) / soundSpeed;

  return {
    tank,
    tankOrigin: [-tank.width / 2, 0, -tank.depth / 2],
    cellSize,
    particleSpacing: cellSize / Math.cbrt(PARTICLES_PER_CELL),
    timeStep,
    gridSize,
    maxParticles: Math.min(
      Math.ceil(gridSize[0] * gridSize[1] * gridSize[2] * PARTICLES_PER_CELL * maxFill),
      DISPATCH_LIMIT,
    ),
    soundSpeed: COURANT_NUMBER,
    stiffness: (PARTICLES_PER_CELL * COURANT_NUMBER ** 2) / TAIT_EXPONENT,
    viscosity,
    foamDecay: Math.exp(-timeStep / FOAM_LIFETIME_SECONDS),
    isLooped: options.isLooped ?? false,
    densityCorrection: 1 - Math.exp(-timeStep / DENSITY_CORRECTION_SECONDS),
  };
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

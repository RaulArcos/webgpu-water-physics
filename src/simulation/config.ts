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
/** kg/m³ */
export const WATER_DENSITY = 1000;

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

/** Cells along each side of the blocks that solvers work with. */
const BLOCK_SIZE = 4;
/** Most blocks in a grid. Each is a workgroup, and a dispatch can start 65535 of them. */
const MAX_BLOCKS = 65_500;
/** How much larger cells get each time that a grid turns out to have too many blocks. */
const COARSER = 1.005;

const REFERENCE_GRAVITY = 9.81;

/** Relative to the longer side of the tank. */
const DEFAULT_HORIZON = 2.5;

/**
 * Time for a particle's tracked density to settle on the measured one, relative to how long a pressure
 * wave takes from the surface to the floor. Much faster, and it keeps pushing the water up and down like
 * a swing, until still water throws up spikes. Much slower, and water loses volume.
 */
const DENSITY_CORRECTION = 1;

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
  /** How deep the water is at the start, in metres. As deep as `maxWaterDepth` if not given. */
  readonly fillDepth?: number;
  /** Fill only part of the tank with particles, and the rest with a flat sea. */
  readonly window?: WindowOptions;
  /** Lets the tank travel with the window through a sea without walls. Needs `window`. */
  readonly isEndless?: boolean;
  /**
   * The window has a multiple of this many cells on each side, and only moves by as many. For solvers on
   * the same grid that work with blocks of cells.
   */
  readonly windowStep?: number;
  /** Draw the window where it would be without steps. On by default. */
  readonly smoothWindow?: boolean;
  /** Metres from the middle of an endless sea to where nothing more of it is drawn. */
  readonly horizon?: number;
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
  readonly sea: {
    readonly edgeWidth: number;
    readonly isEndless: boolean;
    readonly windowStep: number;
    readonly isSmooth: boolean;
    readonly horizon: number;
  } | null;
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
  const { windowStep = 1 } = options;
  const wholeSteps = (count: number) =>
    window ? Math.max(Math.round(count / windowStep), 1) * windowStep : count;
  const cellsAcross = (size: number, cell: number) => Math.max(MIN_CELLS, Math.round(size / cell));
  const gridOf = (cell: number): Vec3 => [
    wholeSteps(cellsAcross(covered.width, cell)),
    cellsAcross(requested.height, cell),
    wholeSteps(cellsAcross(covered.depth, cell)),
  ];
  const cellSize = fitCellSize(Math.cbrt(volume / cellBudget), gridOf);
  const cells = (size: number) => cellsAcross(size, cellSize);
  const gridSize = gridOf(cellSize);
  const isEndless = window !== undefined && (options.isEndless ?? false);
  const margin = isEndless ? 2 * MIN_ENDLESS_MARGIN_CELLS : 0;
  const worldSize: Vec3 = [
    Math.max(wholeSteps(cells(requested.width)), gridSize[0] + margin),
    gridSize[1],
    Math.max(wholeSteps(cells(requested.depth)), gridSize[2] + margin),
  ];
  const [width, height, depth] = scale(worldSize, cellSize);
  const tank: TankSize = { width, height, depth };

  const gravityStrength = Math.max(length(gravity), REFERENCE_GRAVITY);
  const waterDepth = Math.min(options.maxWaterDepth ?? tank.height, tank.height);
  requirePositive('maxWaterDepth', waterDepth);
  const soundSpeed = SOUND_SPEED_FACTOR * Math.sqrt(gravityStrength * waterDepth);
  const timeStep = (stepSize * cellSize) / soundSpeed;
  const waveTime = Math.min(options.fillDepth ?? waterDepth, waterDepth) / soundSpeed;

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
          windowStep,
          isSmooth: options.smoothWindow ?? true,
          horizon: Math.max(
            options.horizon ?? DEFAULT_HORIZON * Math.max(width, depth),
            width,
            depth,
          ),
        }
      : null,
    maxParticles: Math.min(
      Math.ceil(gridSize[0] * gridSize[1] * gridSize[2] * PARTICLES_PER_CELL * maxFill),
      DISPATCH_LIMIT,
    ),
    stiffness: (PARTICLES_PER_CELL * stepSize ** 2) / TAIT_EXPONENT,
    viscosity,
    isLooped: options.isLooped ?? false,
    densityCorrection: 1 - Math.exp(-timeStep / (DENSITY_CORRECTION * waveTime)),
  };
}

/** The size of the smallest cells, from `cellSize` up, whose grid is not too large for the GPU. */
function fitCellSize(cellSize: number, gridOf: (cellSize: number) => Vec3): number {
  const [x, y, z] = gridOf(cellSize).map((cells) => Math.ceil(cells / BLOCK_SIZE)) as [
    number,
    number,
    number,
  ];
  return x * y * z > MAX_BLOCKS ? fitCellSize(cellSize * COARSER, gridOf) : cellSize;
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

/** The solver measures mass in particles. In kg. */
export function particleMass({ cellSize }: SimulationConfig): number {
  return (WATER_DENSITY * cellSize ** 3) / PARTICLES_PER_CELL;
}

/** Turns newtons into the momentum that they give in one substep, in solver units. */
export function forceScale(config: SimulationConfig): number {
  return config.timeStep ** 2 / (particleMass(config) * config.cellSize);
}

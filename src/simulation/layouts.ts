import { defineStruct, loadFunction, storeFunction } from '../gpu/struct';
import { BUCKET_PROFILE } from './collider';

/**
 * Inside the solver, lengths are measured in grid cells and time in substeps. That makes the cell
 * size and the timestep both equal to 1, so they drop out of the shader code. `SimulationConfig`
 * owns the conversion from metres and seconds.
 */
export const SimulationParams = defineStruct('SimulationParams', {
  gridSize: 'vec3u',
  particleCount: 'u32',
  gravity: 'vec3f',
  restDensity: 'f32',
  stiffness: 'f32',
  viscosity: 'f32',
  stirOrigin: 'vec3f',
  stirRadius: 'f32',
  stirDirection: 'vec3f',
  /** How much of the stir velocity is applied each substep, 0 to 1. */
  stirStrength: 'f32',
  stirVelocity: 'vec3f',
  /** Seconds in one substep and metres in one cell, for the few effects that need real units. */
  timeStep: 'f32',
  cellSize: 'f32',
  /** Substeps in this frame. */
  substeps: 'u32',
  /** Share of the measured density blended into each particle per substep, 0 to 1. */
  densityCorrection: 'f32',
  /** 1 if water leaving the tank along x comes back at the other end, or 0 for walls there. */
  isLooped: 'u32',
  /** Speed along +x that a looped tank gives its water. */
  streamSpeed: 'f32',
  /** Share of the stream's velocity applied per substep at the seam, 0 to 1. */
  streamStrength: 'f32',
  /** How far from the seam the stream is driven. */
  streamReach: 'f32',
  /** 1 if the grid is only a window in a larger sea, see sea.ts. */
  hasSea: 'u32',
  /** Size of the whole tank in cells. The same as the grid without a sea. */
  worldSize: 'vec3f',
  /** Depth of the water at rest, slightly squashed by its own weight. */
  waterDepth: 'f32',
  /** Lowest cell of the tank that the grid covers. */
  windowOrigin: 'vec3i',
  /** Cells over which the window blends into the sea. */
  edgeWidth: 'f32',
  /** Where the window was in the last frame. */
  previousOrigin: 'vec3i',
  /** 1 for each side of the window that has sea behind it, or 0 for a wall: -x, -z, +x, +z. */
  openSides: 'vec4f',
  previousOpenSides: 'vec4f',
  /**
   * The window as it is drawn. It follows the point in the middle without steps, and is smaller by
   * `drawnInset` cells on each side so that it never leaves the real one.
   */
  drawnOrigin: 'vec2f',
  drawnInset: 'f32',
  /** 1 in the first step after water was poured in: what is inside of a solid has to go. */
  isFresh: 'u32',
  /** How much faster than usual water has to be to foam. */
  foamSpeed: 'f32',
  /** Depth of the same water if it were not squashed at all. */
  unsquashedDepth: 'f32',
  /** The sideways part of gravity, which moves the sea. */
  tilt: 'vec2f',
  /** 1 if the tank has no walls and travels through an endless sea, see drift.ts. */
  isEndless: 'u32',
  /** Cells that the tank moved since the last frame. */
  shift: 'vec3i',
  /** Where the lowest cell of the tank is stored in the grid and in the sea, which both wrap around. */
  gridOffset: 'vec3u',
  seaOffset: 'vec2u',
  /** 1 if there can be land in the sea, see seabed.ts. */
  hasSeabed: 'u32',
  /** Corner of the tank in the picture of the seabed, and how much of it a cell covers. In pixels. */
  seabedCorner: 'vec2f',
  seabedScale: 'f32',
  /** Slots to look at. The ones from here on are empty. */
  colliderCount: 'u32',
  /** Propellers and fins, see machinery.ts. */
  machineCount: 'u32',
  /** Counts up, for random numbers. */
  frame: 'u32',
});

/** One of the waves of `packSwells`. */
export const SwellLayout = defineStruct('SwellWave', {
  /** Change of the angle per cell along x and z. */
  slope: 'vec2f',
  /** Angle at the corner of the tank. */
  phase: 'f32',
  /** Change of the angle per substep. */
  frequency: 'f32',
  /** Cells. */
  amplitude: 'f32',
  steepness: 'f32',
});

export const MAX_SWELLS = 8;

/** One patch of foam, droplet of spray or cloud of bubbles. */
export const FoamLayout = defineStruct('FoamParticle', {
  position: 'vec3f',
  /** Seconds left. Not in use at 0 or below. */
  life: 'f32',
  velocity: 'vec3f',
  /** How much water is around it: 0 is flying, 1 is deep under water. */
  wetness: 'f32',
});

/** In solver units, like everything else here. The renderer converts it to metres. */
export const ColliderLayout = defineStruct('Collider', {
  center: 'vec3f',
  /** One of `SHAPE_IDS`, or 0 for an unused slot. */
  shape: 'u32',
  /** Half the size on each axis. */
  extent: 'vec3f',
  /** Radius of a sphere around the whole solid. */
  radius: 'f32',
  velocity: 'vec3f',
  /** 0 for solids that the water cannot move. */
  inverseMass: 'f32',
  /** Radians per substep. */
  angularVelocity: 'vec3f',
  /** Share of it that the shape of its hull carries, and not the particles. */
  steady: 'f32',
  /** Height above its lowest point from which the water feels it. */
  keelGap: 'f32',
  rotation: 'vec4f',
  /** Around the solid's own axes. */
  inverseInertia: 'vec3f',
  /** Where its weight sits, from the centre along its own axes. */
  ballast: 'vec3f',
  /** Momentum added each substep by the user's `force` and `torque`. */
  push: 'vec3f',
  twist: 'vec3f',
  /** Height of the sea's waves here, then their slope along x and z. */
  lift: 'vec3f',
  /** Change of `lift` per substep. */
  rise: 'vec3f',
  /** 1 while it floats in water that nothing has disturbed, where its hull carries it as at sea. */
  stillness: 'f32',
  /** Its velocity after the last substep, which tells how hard it is being pushed around. */
  lastVelocity: 'vec3f',
});

export const MAX_COLLIDERS = 24;

/**
 * WGSL for each struct and the functions that copy one from or to a storage array, which has to be
 * called `foam` or `colliders`. `store...` needs that array to be writable.
 */
export const foamWgsl = FoamLayout.wgsl + loadFunction(FoamLayout, 'foam');
export const storeFoamWgsl = storeFunction(FoamLayout, 'foam');
const profileWgsl = BUCKET_PROFILE.map(([x, y]) => `vec2f(${x}, ${y})`).join(', ');
export const colliderStructWgsl =
  ColliderLayout.wgsl +
  loadFunction(ColliderLayout, 'colliders') +
  `const MAX_COLLIDERS = ${MAX_COLLIDERS};\n` +
  `var<private> BUCKET_PROFILE: array<vec2f, ${BUCKET_PROFILE.length}> = array(${profileWgsl});\n`;
export const swellStructWgsl = `${SwellLayout.wgsl}const MAX_SWELLS = ${MAX_SWELLS}u;\n`;
export const storeColliderWgsl = storeFunction(ColliderLayout, 'colliders');

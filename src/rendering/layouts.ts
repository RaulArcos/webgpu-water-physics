import { defineStruct } from '../gpu/struct';

/** Per-frame values shared by every render pass. World space, in metres. */
export const FrameLayout = defineStruct('Frame', {
  view: 'mat4x4f',
  projection: 'mat4x4f',
  cameraPosition: 'vec3f',
  particleRadius: 'f32',
  cameraForward: 'vec3f',
  /** Particle positions are in cells. This and tankMin take them to world space. */
  cellSize: 'f32',
  cameraRight: 'vec3f',
  /** Converts summed sphere depth to metres of water, since the drawn spheres overlap. */
  thicknessScale: 'f32',
  cameraUp: 'vec3f',
  tankMin: 'vec3f',
  tileSize: 'f32',
  tankMax: 'vec3f',
  floorThickness: 'f32',
  /** Light absorbed per metre of water. */
  absorption: 'vec3f',
  scatter: 'vec3f',
  floorColor: 'vec3f',
  /** Alpha is 0 for a transparent canvas. */
  background: 'vec4f',
  resolution: 'vec2f',
  /** Multiplies how much of the water the foam covers. */
  foamAmount: 'f32',
  /** Substeps between the state of the solver and the time of the frame. */
  ahead: 'f32',
  /** Whether instances are entries of `SurfaceParticles`, or particles themselves. */
  usesSurfaceList: 'u32',
  /** Metres of water in a sea at rest, or 0 without a sea. */
  seaDepth: 'f32',
  /** The part of the floor that has particles, along x and z. */
  windowMin: 'vec2f',
  windowMax: 'vec2f',
  /**
   * Where the walls and the floor end. Far beyond the tank if the sea is endless, and below it if there
   * is still water under the simulated water.
   */
  boundsMin: 'vec3f',
  boundsMax: 'vec3f',
  /** Cells that the tank has moved, so that patterns can stay in place. */
  driftCells: 'vec2i',
  /** Corner of the tank in the picture of the seabed, and how much of it a cell covers. In pixels. */
  seabedCorner: 'vec2f',
  seabedScale: 'f32',
  /** Metres at which things fade into the background, or 0 for never. */
  haze: 'f32',
  /** Whether the background is the sky. */
  showsSky: 'u32',
  /** Propellers and fins to draw. */
  machineCount: 'u32',
  /** Most looks at the backdrop for each reflection, or 0 to only reflect the sky. */
  reflectionSteps: 'u32',
  /** Cells that the picture of the ripples covers along x and z, or 0 without ripples. */
  rippleCells: 'vec2f',
  /** Metres from the camera up to which loose particles are drawn in pieces. */
  splitReach: 'f32',
});

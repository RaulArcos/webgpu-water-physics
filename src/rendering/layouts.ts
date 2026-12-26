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
});

import { defineStruct } from '../gpu/struct';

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
  soundSpeed: 'f32',
  /** Multiplier applied to foam each substep. */
  foamDecay: 'f32',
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
});

export const ParticleLayout = defineStruct('Particle', {
  position: 'vec3f',
  /** Particles per cell around this one. */
  density: 'f32',
  velocity: 'vec3f',
  /** 0 is clear water, 1 is fully aerated. */
  foam: 'f32',
  /** Local velocity gradient (the APIC "C" matrix). */
  affine: 'mat3x3f',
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
  rotation: 'vec4f',
  /** Around the solid's own axes. */
  inverseInertia: 'vec3f',
  /** Momentum added each substep by the user's `force` and `torque`. */
  push: 'vec3f',
  twist: 'vec3f',
});

export const MAX_COLLIDERS = 16;

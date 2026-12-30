import { PARTICLES_PER_CELL } from '../simulation/config';
import surfaceListWgsl from '../simulation/shaders/surface-list.wgsl?raw';
import type { FluidSimulation } from '../simulation/fluid-simulation';
import { FrameLayout } from './layouts';
import drawnParticleWgsl from './shaders/drawn-particle.wgsl?raw';
import drawnPositionWgsl from './shaders/drawn-position.wgsl?raw';
import mergingWgsl from './shaders/merging.wgsl?raw';

/** What every pass that draws particles needs. */
export interface ParticleInputs {
  /** WGSL to find out where a particle is drawn. Takes the first bindings of group 0. */
  readonly modules: readonly string[];
  /** For those bindings, in order. */
  readonly resources: readonly GPUBindingResource[];
}

export function createParticleInputs(
  simulation: FluidSimulation,
  frameBuffer: GPUBuffer,
  sea: SeaInputs,
): ParticleInputs {
  return {
    modules: [
      FrameLayout.wgsl,
      simulation.format.wgsl,
      `const PARTICLES_PER_CELL = ${PARTICLES_PER_CELL}.0;\n`,
      surfaceListWgsl,
      drawnParticleWgsl,
      drawnPositionWgsl,
      mergingWgsl,
    ],
    resources: [
      { buffer: frameBuffer },
      { buffer: simulation.particleBuffer },
      { buffer: simulation.surface.buffer },
      sea.map,
      sea.sampler,
    ],
  };
}

export interface SeaInputs {
  /** `Sea.map`, or an empty texture without a sea. */
  readonly map: GPUTextureView;
  readonly sampler: GPUSampler;
}

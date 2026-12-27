import type { FluidSimulation } from '../simulation/fluid-simulation';
import { FrameLayout } from './layouts';
import type { SeaInputs } from './particle-inputs';
import { bindResources, createPassPipeline, type Draw } from './pipelines';
import seaSurfaceWgsl from './shaders/sea-surface.wgsl?raw';

export interface SeaSurfaceOptions {
  readonly format: GPUTextureFormat;
  readonly depthFormat: GPUTextureFormat;
  /** Look straight down and draw heights, instead of distances from the camera. */
  readonly fromAbove: boolean;
}

/** Draws the sea into the same image as the particles, or null if there is no sea. */
export function createSeaDraw(
  { device, config, sea }: FluidSimulation,
  frameBuffer: GPUBuffer,
  inputs: SeaInputs,
  { format, depthFormat, fromAbove }: SeaSurfaceOptions,
): Draw | null {
  if (!sea) return null;
  const pipeline = createPassPipeline(device, {
    label: 'sea surface',
    code: [FrameLayout.wgsl, seaSurfaceWgsl],
    geometry: 'quads',
    target: { format },
    depthFormat,
    constants: { fromAbove: Number(fromAbove) },
  });
  const [width, , depth] = config.worldSize;
  return {
    pipeline,
    bindings: bindResources(device, pipeline, [
      { buffer: frameBuffer },
      inputs.map,
      inputs.sampler,
    ]),
    // The surface, and the four sides of the tank.
    quads: width * depth + 2 * (width + depth),
  };
}

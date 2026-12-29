import type { SimulationConfig } from '../simulation/config';
import type { FluidSimulation } from '../simulation/fluid-simulation';
import { FrameLayout } from './layouts';
import type { SeaInputs } from './particle-inputs';
import { bindResources, createPassPipeline, type Draw } from './pipelines';
import { colliderStructWgsl, swellStructWgsl } from '../simulation/layouts';
import colliderWgsl from '../simulation/shaders/collider.wgsl?raw';
import swellWgsl from '../simulation/shaders/swell.wgsl?raw';
import seabedWgsl from '../simulation/shaders/seabed.wgsl?raw';
import mergingWgsl from './shaders/merging.wgsl?raw';
import seaSurfaceWgsl from './shaders/sea-surface.wgsl?raw';

/** Quads on each side of an endless sea that carry on beyond the part that is simulated. */
const OUTER_RINGS = 48;

/** Distance in metres from the middle of an endless sea to where its surface stops. */
export const endlessReach = ({ sea }: SimulationConfig): number => sea?.horizon ?? 0;

export interface SeaSurfaceOptions {
  readonly format: GPUTextureFormat;
  readonly depthFormat: GPUTextureFormat;
  /** Look straight down and draw heights, instead of distances from the camera. */
  readonly fromAbove: boolean;
}

/** Draws the sea into the same image as the particles, or null if there is no sea. */
export function createSeaDraw(
  { device, config, sea, seabed, colliders }: FluidSimulation,
  frameBuffer: GPUBuffer,
  inputs: SeaInputs,
  { format, depthFormat, fromAbove }: SeaSurfaceOptions,
): Draw | null {
  if (!sea) return null;
  const rings = config.sea?.isEndless && !fromAbove ? OUTER_RINGS : 0;
  const [width, , depth] = config.worldSize;
  const pipeline = createPassPipeline(device, {
    label: 'sea surface',
    code: [
      FrameLayout.wgsl,
      swellStructWgsl,
      swellWgsl,
      seabedWgsl,
      mergingWgsl,
      colliderStructWgsl,
      colliderWgsl,
      seaSurfaceWgsl,
    ],
    geometry: 'quads',
    target: { format },
    depthFormat,
    constants: {
      fromAbove: Number(fromAbove),
      outerRings: rings,
      outerReach: endlessReach(config) / config.cellSize - Math.max(width, depth) / 2,
    },
  });
  const surface = (width + 2 * rings) * (depth + 2 * rings);
  const sides = rings > 0 ? 0 : 2 * (width + depth);
  return {
    pipeline,
    bindings: bindResources(device, pipeline, [
      { buffer: frameBuffer },
      inputs.map,
      inputs.sampler,
      { buffer: sea.swells },
      seabed.texture.createView(),
      { buffer: colliders.buffer },
    ]),
    quads: surface + sides,
  };
}

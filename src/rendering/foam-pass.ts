import type { Bindings } from '../gpu/pipeline';
import type { FluidSimulation } from '../simulation/fluid-simulation';
import { foamListWgsl } from '../simulation/foam';
import { foamWgsl as foamStructWgsl } from '../simulation/layouts';
import { createFoamLace } from './foam-lace';
import { FrameLayout } from './layouts';
import type { SeaInputs } from './particle-inputs';
import { bindResources, createPassPipeline, drawPass, type RenderPipeline } from './pipelines';
import cameraRayWgsl from './shaders/camera-ray.wgsl?raw';
import drawnPositionWgsl from './shaders/drawn-position.wgsl?raw';
import foamWgsl from './shaders/foam.wgsl?raw';
import surfaceSamplingWgsl from './shaders/surface-sampling.wgsl?raw';

export const FOAM_FORMAT = 'rgba16float';
/** Foam is soft, and at full resolution the overlapping patches cost too much. */
export const FOAM_DOWNSCALE = 2;

/** Draws the foam into a density image. The composite pass lights it and puts it on the water. */
export class FoamPass {
  readonly #device: GPUDevice;
  readonly #simulation: FluidSimulation;
  readonly #frameBuffer: GPUBuffer;
  readonly #pipeline: RenderPipeline;
  readonly #lace: GPUTexture;
  readonly #sampler: GPUSampler;
  readonly #sea: SeaInputs;

  constructor(simulation: FluidSimulation, frameBuffer: GPUBuffer, sea: SeaInputs) {
    const { device } = simulation;
    this.#device = device;
    this.#simulation = simulation;
    this.#frameBuffer = frameBuffer;
    this.#sea = sea;
    this.#lace = createFoamLace(device);
    this.#sampler = device.createSampler({
      addressModeU: 'repeat',
      addressModeV: 'repeat',
      magFilter: 'linear',
      minFilter: 'linear',
      mipmapFilter: 'linear',
    });
    const add: GPUBlendComponent = { srcFactor: 'one', dstFactor: 'one' };
    this.#pipeline = createPassPipeline(device, {
      label: 'foam',
      code: [
        FrameLayout.wgsl,
        `const LIVE_ONLY = ${simulation.foam.liveOnly};\n`,
        foamStructWgsl,
        foamListWgsl,
        drawnPositionWgsl,
        cameraRayWgsl,
        surfaceSamplingWgsl,
        foamWgsl,
      ],
      geometry: 'quads',
      target: { format: FOAM_FORMAT, blend: { color: add, alpha: add } },
      constants: { downscale: FOAM_DOWNSCALE },
    });
  }

  /** `surface` is the finished water surface, as distances from the camera. */
  bind(surface: GPUTextureView): Bindings {
    return bindResources(this.#device, this.#pipeline, [
      { buffer: this.#frameBuffer },
      { buffer: this.#simulation.foam.buffer },
      surface,
      this.#lace.createView(),
      this.#sampler,
      { buffer: this.#simulation.foam.list },
      this.#sea.map,
      this.#sea.sampler,
    ]);
  }

  render(encoder: GPUCommandEncoder, bindings: Bindings, target: GPUTextureView): void {
    const { liveOnly, list, capacity } = this.#simulation.foam;
    const quads = liveOnly ? list : capacity;
    drawPass(encoder, { target }, { pipeline: this.#pipeline, bindings, quads });
  }

  destroy(): void {
    this.#lace.destroy();
  }
}

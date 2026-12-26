import type { FluidSimulation } from '../simulation/fluid-simulation';
import { foamWgsl as foamStructWgsl } from '../simulation/layouts';
import { createFoamLace } from './foam-lace';
import { FrameLayout } from './layouts';
import { bindResources, createPassPipeline, drawPass } from './pipelines';
import cameraRayWgsl from './shaders/camera-ray.wgsl?raw';
import foamWgsl from './shaders/foam.wgsl?raw';

export const FOAM_FORMAT = 'rgba16float';
/** Foam is soft, and at full resolution the overlapping patches cost too much. */
export const FOAM_DOWNSCALE = 2;

/** Draws the foam into a density image. The composite pass lights it and puts it on the water. */
export class FoamPass {
  readonly #device: GPUDevice;
  readonly #simulation: FluidSimulation;
  readonly #frameBuffer: GPUBuffer;
  readonly #pipeline: GPURenderPipeline;
  readonly #lace: GPUTexture;
  readonly #sampler: GPUSampler;

  constructor(simulation: FluidSimulation, frameBuffer: GPUBuffer) {
    const { device } = simulation;
    this.#device = device;
    this.#simulation = simulation;
    this.#frameBuffer = frameBuffer;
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
      code: [FrameLayout.wgsl, foamStructWgsl, cameraRayWgsl, foamWgsl],
      geometry: 'quads',
      target: { format: FOAM_FORMAT, blend: { color: add, alpha: add } },
      constants: { downscale: FOAM_DOWNSCALE },
    });
  }

  /** `surface` is the finished water surface, as distances from the camera. */
  bind(surface: GPUTextureView): GPUBindGroup {
    return bindResources(this.#device, this.#pipeline, [
      { buffer: this.#frameBuffer },
      { buffer: this.#simulation.foam.buffer },
      surface,
      this.#lace.createView(),
      this.#sampler,
    ]);
  }

  render(encoder: GPUCommandEncoder, bindings: GPUBindGroup, target: GPUTextureView): void {
    drawPass(encoder, {
      pipeline: this.#pipeline,
      bindings,
      target,
      quads: this.#simulation.foam.capacity,
    });
  }

  destroy(): void {
    this.#lace.destroy();
  }
}

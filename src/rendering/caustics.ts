import type { FluidSimulation } from '../simulation/fluid-simulation';
import type { ParticleInputs, SeaInputs } from './particle-inputs';
import {
  bindResources,
  createPassPipeline,
  drawPass,
  TextureSet,
  type Draw,
  type RenderPipeline,
} from './pipelines';
import blurHeightWgsl from './shaders/blur-height.wgsl?raw';
import causticsWgsl from './shaders/caustics.wgsl?raw';
import fullscreenWgsl from './shaders/fullscreen.wgsl?raw';
import mergeHeightsWgsl from './shaders/merge-heights.wgsl?raw';
import mergingWgsl from './shaders/merging.wgsl?raw';
import surfaceHeightWgsl from './shaders/surface-height.wgsl?raw';

const PIXELS_PER_CELL = 3;
/** Along each side. A very large sea gets coarser light patterns instead of slow ones. */
const MOST_PIXELS = 1536;
const HEIGHT_FORMAT = 'r32float';
const DEPTH_FORMAT = 'depth32float';
const OUTPUT_FORMAT = 'rg16float';

/** Works out how the water surface focuses sunlight onto the tank floor. */
export class Caustics {
  /** Seen from above: brightness in red, water height in metres in green. */
  readonly output: GPUTextureView;

  readonly #textures: TextureSet;
  readonly #drawHeights: (encoder: GPUCommandEncoder, quads: number | GPUBuffer) => void;
  readonly #passes: ((encoder: GPUCommandEncoder) => void)[];

  /** `seaDraw` draws the height of the water where there are no particles. */
  constructor(
    simulation: FluidSimulation,
    frameBuffer: GPUBuffer,
    frameWgsl: string,
    particles: ParticleInputs,
    sea: SeaInputs,
    seaDraw: Draw | null,
  ) {
    const { device, config } = simulation;
    const [cellsX, , cellsZ] = config.worldSize;
    const pixelsPerCell = Math.min(PIXELS_PER_CELL, MOST_PIXELS / Math.max(cellsX, cellsZ));
    this.#textures = new TextureSet(
      device,
      Math.ceil(cellsX * pixelsPerCell),
      Math.ceil(cellsZ * pixelsPerCell),
    );
    const height = this.#textures.createView('surface height', HEIGHT_FORMAT);
    const scratch = this.#textures.createView('surface height scratch', HEIGHT_FORMAT);
    const depth = this.#textures.createView('surface height depth', DEPTH_FORMAT);
    this.output = this.#textures.createView('caustics', OUTPUT_FORMAT);

    const heightPipeline = createPassPipeline(device, {
      label: 'surface height',
      code: [...particles.modules, surfaceHeightWgsl],
      geometry: 'quads',
      target: { format: HEIGHT_FORMAT },
      depthFormat: DEPTH_FORMAT,
    });
    const blurPipeline = (directionX: number, directionY: number) =>
      createPassPipeline(device, {
        label: 'blur height',
        code: [fullscreenWgsl, blurHeightWgsl],
        geometry: 'fullscreen',
        target: { format: HEIGHT_FORMAT },
        constants: { directionX, directionY },
      });
    const blurHorizontal = blurPipeline(1, 0);
    const blurVertical = blurPipeline(0, 1);
    const mergePipeline = createPassPipeline(device, {
      label: 'merge heights',
      code: [frameWgsl, fullscreenWgsl, mergingWgsl, mergeHeightsWgsl],
      geometry: 'fullscreen',
      target: { format: HEIGHT_FORMAT },
    });
    const causticsPipeline = createPassPipeline(device, {
      label: 'caustics',
      code: [frameWgsl, fullscreenWgsl, causticsWgsl],
      geometry: 'fullscreen',
      target: { format: OUTPUT_FORMAT },
    });

    const frame = { buffer: frameBuffer };
    const heightBindings = bindResources(device, heightPipeline, particles.resources);
    const fullscreen = (
      pipeline: RenderPipeline,
      inputs: GPUBindingResource[],
      target: GPUTextureView,
    ) => {
      const bindings = bindResources(device, pipeline, inputs);
      return (encoder: GPUCommandEncoder) => drawPass(encoder, { target }, { pipeline, bindings });
    };
    this.#drawHeights = (encoder, quads) => {
      const draw = { pipeline: heightPipeline, bindings: heightBindings, quads };
      drawPass(encoder, { target: height, depth }, draw, ...(seaDraw ? [seaDraw] : []));
    };
    this.#passes = [
      fullscreen(blurHorizontal, [height], scratch),
      fullscreen(blurVertical, [scratch], height),
      ...(seaDraw
        ? [fullscreen(mergePipeline, [frame, height, sea.map, sea.sampler], scratch)]
        : []),
      fullscreen(causticsPipeline, [frame, seaDraw ? scratch : height], this.output),
    ];
  }

  /** `quads` are the particles to draw. */
  render(encoder: GPUCommandEncoder, quads: number | GPUBuffer): void {
    this.#drawHeights(encoder, quads);
    for (const pass of this.#passes) pass(encoder);
  }

  destroy(): void {
    this.#textures.destroy();
  }
}

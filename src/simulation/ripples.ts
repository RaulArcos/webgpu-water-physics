import type { SimulationConfig } from './config';
import { colliderStructWgsl } from './layouts';
import colliderWgsl from './shaders/collider.wgsl?raw';
import findFlowWgsl from './shaders/find-flow.wgsl?raw';
import moveRipplesWgsl from './shaders/move-ripples.wgsl?raw';
import windowWgsl from './shaders/window.wgsl?raw';
import { bindStage, createStage, createStagePipeline, runStage, type Stage } from './stage';

/** Along each side, as in move-ripples.wgsl. */
const WORKGROUP_SIZE = 8;

export interface RippleSources {
  readonly params: GPUBuffer;
  readonly grid: GPUBuffer;
  readonly colliders: GPUBuffer;
  /** Texels per cell along each side. */
  readonly detail: number;
}

/**
 * Waves that are too short for the grid, on top of the surface.
 *
 * Like foam, they follow the water but never push it. They are a picture of heights that is worked out
 * from the one before, so there are two that take turns.
 */
export class Ripples {
  readonly #device: GPUDevice;
  readonly #textures: readonly [GPUTexture, GPUTexture];
  readonly #flow: GPUBuffer;
  readonly #findFlow: Stage;
  /** From the first to the second, and back. */
  readonly #move: readonly [Stage, Stage];
  readonly #columns: number;
  #turn: 0 | 1 = 0;

  constructor(device: GPUDevice, { gridSize }: SimulationConfig, sources: RippleSources) {
    this.#device = device;
    const [width, , depth] = gridSize;
    this.#columns = width * depth;
    const createTexture = () =>
      device.createTexture({
        label: 'ripples',
        size: [width * sources.detail, depth * sources.detail],
        format: 'rgba16float',
        usage:
          GPUTextureUsage.TEXTURE_BINDING |
          GPUTextureUsage.STORAGE_BINDING |
          GPUTextureUsage.COPY_DST |
          GPUTextureUsage.COPY_SRC,
      });
    this.#textures = [createTexture(), createTexture()];
    this.#flow = device.createBuffer({
      label: 'surface flow',
      size: this.#columns * 16,
      usage: GPUBufferUsage.STORAGE,
    });
    this.#findFlow = createStage(
      device,
      'find flow',
      [windowWgsl, findFlowWgsl],
      [sources.params, sources.grid, this.#flow],
    );
    const pipeline = createStagePipeline(device, 'move ripples', [
      colliderStructWgsl,
      colliderWgsl,
      windowWgsl,
      moveRipplesWgsl,
    ]);
    const wrapping = device.createSampler({
      magFilter: 'linear',
      minFilter: 'linear',
      addressModeU: 'repeat',
      addressModeV: 'repeat',
    });
    const [a, b] = this.#textures.map((texture) => texture.createView()) as [
      GPUTextureView,
      GPUTextureView,
    ];
    const between = (before: GPUTextureView, after: GPUTextureView) =>
      bindStage(device, pipeline, [
        sources.params,
        this.#flow,
        sources.colliders,
        before,
        wrapping,
        after,
      ]);
    this.#move = [between(a, b), between(b, a)];
  }

  /** The newest picture. Which one of the two that is changes with every step. */
  get current(): 0 | 1 {
    return this.#turn;
  }

  /**
   * Height in cells, its change per second, and the slope along x and z. Wraps around like the grid does,
   * so that a cell of the tank always has the same place.
   */
  get textures(): readonly [GPUTexture, GPUTexture] {
    return this.#textures;
  }

  step(pass: GPUComputePassEncoder): void {
    runStage(pass, this.#findFlow, this.#columns);
    const { pipeline, bindings } = this.#move[this.#turn];
    const { width, height } = this.#textures[0];
    pass.setPipeline(pipeline.handle);
    pass.setBindGroup(0, bindings.handle);
    pass.dispatchWorkgroups(Math.ceil(width / WORKGROUP_SIZE), Math.ceil(height / WORKGROUP_SIZE));
    this.#turn = this.#turn === 0 ? 1 : 0;
  }

  clear(): void {
    for (const texture of this.#textures) {
      const { width, height } = texture;
      const bytesPerRow = width * 8;
      this.#device.queue.writeTexture(
        { texture },
        new Uint8Array(bytesPerRow * height),
        { bytesPerRow },
        [width, height],
      );
    }
  }

  destroy(): void {
    for (const texture of this.#textures) texture.destroy();
    this.#flow.destroy();
  }
}

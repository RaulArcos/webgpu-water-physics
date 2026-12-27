import type { SimulationConfig } from './config';
import { colliderStructWgsl, MAX_SWELLS, SwellLayout, swellStructWgsl } from './layouts';
import type { ParticleFormat } from './particle-format';
import colliderWgsl from './shaders/collider.wgsl?raw';
import columnsWgsl from './shaders/columns.wgsl?raw';
import moveWindowWgsl from './shaders/move-window.wgsl?raw';
import seaColumnsWgsl from './shaders/sea-columns.wgsl?raw';
import seaFlowsWgsl from './shaders/sea-flows.wgsl?raw';
import seaHeightsWgsl from './shaders/sea-heights.wgsl?raw';
import seaMapWgsl from './shaders/sea-map.wgsl?raw';
import seaSolidsWgsl from './shaders/sea-solids.wgsl?raw';
import seaTakeOverWgsl from './shaders/sea-take-over.wgsl?raw';
import seaWgsl from './shaders/sea.wgsl?raw';
import stirWgsl from './shaders/stir.wgsl?raw';
import swellWgsl from './shaders/swell.wgsl?raw';
import windowWgsl from './shaders/window.wgsl?raw';
import { createStage, runStage, type Stage } from './stage';

export interface SeaSources {
  readonly params: GPUBuffer;
  readonly particles: GPUBuffer;
  readonly format: ParticleFormat;
  readonly grid: GPUBuffer;
  readonly colliders: GPUBuffer;
}

const HEIGHT_BYTES = 8;
const FLOW_BYTES = 8;
const COLUMN_BYTES = 12;

/**
 * The part of a tank that has no particles: a flat grid with the height of the water in every cell.
 *
 * Solves the linear shallow water equations. It takes over the waves that leave the window of the
 * particles, but gives none back: those pass under the particles and only lift what is drawn. See
 * docs/architecture.md.
 */
export class Sea {
  /** One pixel per cell of the tank. The channels are described in sea-map.wgsl. */
  readonly map: GPUTexture;
  readonly #device: GPUDevice;
  readonly #cellCount: number;
  readonly #columnCount: number;
  /** Height and its change per substep for every cell of the tank. See sea.wgsl. */
  readonly heights: GPUBuffer;
  readonly #columns: GPUBuffer;
  /** Speeds between cells. See sea-flows.wgsl. */
  readonly flows: GPUBuffer;
  /** Waves that cross the whole sea, from `packSwells`. */
  readonly swells: GPUBuffer;
  readonly #moveWindow: Stage;
  readonly #takeOver: Stage;
  readonly #moveFlows: Stage;
  readonly #moveHeights: Stage;
  readonly #moveSolids: Stage;
  readonly #measureColumns: Stage;
  readonly #drawMap: Stage;

  constructor(device: GPUDevice, config: SimulationConfig, sources: SeaSources) {
    const { worldSize, gridSize } = config;
    const { params, particles, format, grid, colliders } = sources;
    this.#device = device;
    this.#cellCount = worldSize[0] * worldSize[2];
    this.#columnCount = gridSize[0] * gridSize[2];

    const createBuffer = (label: string, size: number) =>
      device.createBuffer({
        label,
        size,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
      });
    this.#columns = createBuffer('water columns', this.#columnCount * COLUMN_BYTES);
    this.heights = createBuffer('sea heights', this.#cellCount * HEIGHT_BYTES);
    this.flows = createBuffer('sea flows', this.#cellCount * FLOW_BYTES);
    this.swells = device.createBuffer({
      label: 'swells',
      size: SwellLayout.size * MAX_SWELLS,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.map = device.createTexture({
      label: 'sea map',
      size: [worldSize[0], worldSize[2]],
      format: 'rgba16float',
      usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING,
    });

    const common = [windowWgsl, seaWgsl];
    const swell = swellStructWgsl + swellWgsl;
    this.#moveWindow = createStage(
      device,
      'move window',
      [format.wgsl, format.storeWgsl, moveWindowWgsl],
      [params, particles],
    );
    this.#takeOver = createStage(
      device,
      'sea takes over',
      [...common, columnsWgsl, seaTakeOverWgsl],
      [params, this.#columns, this.heights, this.flows],
    );
    this.#moveFlows = createStage(
      device,
      'sea flows',
      [...common, columnsWgsl, stirWgsl, seaFlowsWgsl],
      [params, this.#columns, this.heights, this.flows],
    );
    this.#moveHeights = createStage(
      device,
      'sea heights',
      [...common, columnsWgsl, seaHeightsWgsl],
      [params, this.#columns, this.flows, this.heights],
    );
    this.#moveSolids = createStage(
      device,
      'sea solids',
      [...common, swell, colliderStructWgsl, colliderWgsl, seaSolidsWgsl],
      [params, colliders, this.heights, this.swells],
    );
    this.#measureColumns = createStage(
      device,
      'sea columns',
      [...common, seaColumnsWgsl],
      [params, grid, this.#columns],
    );
    this.#drawMap = createStage(
      device,
      'sea map',
      [...common, columnsWgsl, swell, seaMapWgsl],
      [params, this.#columns, this.heights, this.swells, this.map.createView()],
    );
  }

  /** Call when the window has moved, before anything else reads the particles. */
  moveWindow(pass: GPUComputePassEncoder, particleCount: number): void {
    runStage(pass, this.#takeOver, this.#cellCount);
    runStage(pass, this.#moveWindow, particleCount);
  }

  substep(pass: GPUComputePassEncoder): void {
    runStage(pass, this.#moveFlows, this.#cellCount);
    runStage(pass, this.#moveHeights, this.#cellCount);
    runStage(pass, this.#moveSolids);
  }

  /** Call once per frame, after the substeps. */
  finish(pass: GPUComputePassEncoder): void {
    runStage(pass, this.#measureColumns, this.#columnCount);
    runStage(pass, this.#drawMap, this.#cellCount);
  }

  clear(): void {
    const encoder = this.#device.createCommandEncoder({ label: 'clear sea' });
    for (const buffer of [this.#columns, this.heights, this.flows]) encoder.clearBuffer(buffer);
    this.#device.queue.submit([encoder.finish()]);
  }

  destroy(): void {
    for (const buffer of [this.#columns, this.heights, this.flows]) buffer.destroy();
    this.swells.destroy();
    this.map.destroy();
  }
}

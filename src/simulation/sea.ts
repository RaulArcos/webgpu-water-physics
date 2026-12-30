import type { SimulationConfig } from './config';
import { colliderStructWgsl, MAX_SWELLS, SwellLayout, swellStructWgsl } from './layouts';
import type { ParticleFormat } from './particle-format';
import colliderWgsl from './shaders/collider.wgsl?raw';
import columnSumWgsl from './shaders/column-sum.wgsl?raw';
import columnsWgsl from './shaders/columns.wgsl?raw';
import followTideWgsl from './shaders/follow-tide.wgsl?raw';
import measureTideWgsl from './shaders/measure-tide.wgsl?raw';
import moveWindowWgsl from './shaders/move-window.wgsl?raw';
import planTideWgsl from './shaders/plan-tide.wgsl?raw';
import seaBedsWgsl from './shaders/sea-beds.wgsl?raw';
import seaColumnsWgsl from './shaders/sea-columns.wgsl?raw';
import seaFlowsWgsl from './shaders/sea-flows.wgsl?raw';
import seaHeightsWgsl from './shaders/sea-heights.wgsl?raw';
import seaMapWgsl from './shaders/sea-map.wgsl?raw';
import seaSolidsWgsl from './shaders/sea-solids.wgsl?raw';
import seaTakeOverWgsl from './shaders/sea-take-over.wgsl?raw';
import seaWgsl from './shaders/sea.wgsl?raw';
import seabedWgsl from './shaders/seabed.wgsl?raw';
import stirWgsl from './shaders/stir.wgsl?raw';
import swellWgsl from './shaders/swell.wgsl?raw';
import tideWgsl from './shaders/tide.wgsl?raw';
import sumColumnsWgsl from './shaders/sum-columns.wgsl?raw';
import windowWgsl from './shaders/window.wgsl?raw';
import { createStage, runStage, type Stage } from './stage';

export interface SeaSources {
  readonly params: GPUBuffer;
  readonly particles: GPUBuffer;
  readonly format: ParticleFormat;
  readonly grid: GPUBuffer;
  readonly colliders: GPUBuffer;
  /** See `SeabedMap`. */
  readonly seabed: GPUTexture;
  readonly hasSeabed: boolean;
}

const HEIGHT_BYTES = 8;
const FLOW_BYTES = 8;
const COLUMN_SUM_BYTES = 24;
const COLUMN_BYTES = 20;
const BED_BYTES = 8;
const TIDE_BYTES = 20;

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
  readonly #columnSums: GPUBuffer;
  /** What the particles do in each column of the window. See `Column` in sea.wgsl. */
  readonly columns: GPUBuffer;
  /** Speeds between cells. See sea-flows.wgsl. */
  readonly flows: GPUBuffer;
  /** Waves that cross the whole sea, from `packSwells`. */
  readonly swells: GPUBuffer;
  /** Height of the land in cells and share of the swell, for every cell of the tank. */
  readonly #beds: GPUBuffer;
  #landChanges = false;
  #bedsAreOld = true;
  readonly #layBeds: Stage;
  readonly #moveWindow: Stage;
  /** One number. See move-window.wgsl. */
  readonly #arrivals: GPUBuffer;
  readonly #takeOver: Stage;
  readonly #moveFlows: Stage;
  readonly #moveHeights: Stage;
  readonly #moveSolids: Stage;
  readonly #sumColumns: Stage;
  /** Keeps the level where the land changes. Null without any land. */
  readonly #tide: {
    readonly buffer: GPUBuffer;
    readonly inlets: GPUBuffer;
    readonly measure: Stage;
    readonly plan: Stage;
    readonly follow: Stage;
  } | null;
  readonly #measureColumns: Stage;
  readonly #drawMap: Stage;

  constructor(device: GPUDevice, config: SimulationConfig, sources: SeaSources) {
    const { worldSize, gridSize } = config;
    const { params, particles, format, grid, colliders, seabed } = sources;
    this.#device = device;
    this.#cellCount = worldSize[0] * worldSize[2];
    this.#columnCount = gridSize[0] * gridSize[2];

    const createBuffer = (label: string, size: number) =>
      device.createBuffer({
        label,
        size,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
      });
    this.#columnSums = createBuffer('column sums', this.#columnCount * COLUMN_SUM_BYTES);
    this.columns = createBuffer('water columns', this.#columnCount * COLUMN_BYTES);
    this.heights = createBuffer('sea heights', this.#cellCount * HEIGHT_BYTES);
    this.flows = createBuffer('sea flows', this.#cellCount * FLOW_BYTES);
    this.#arrivals = createBuffer('arrivals', Uint32Array.BYTES_PER_ELEMENT);
    this.#beds = createBuffer('sea beds', this.#cellCount * BED_BYTES);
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
    const beds = this.#beds;
    this.#layBeds = createStage(
      device,
      'sea beds',
      [...common, seabedWgsl, seaBedsWgsl],
      [params, beds, seabed.createView()],
    );
    this.#moveWindow = createStage(
      device,
      'move window',
      [...common, format.wgsl, format.storeWgsl, colliderStructWgsl, colliderWgsl, moveWindowWgsl],
      [params, particles, beds, colliders, this.#arrivals],
    );
    this.#takeOver = createStage(
      device,
      'sea takes over',
      [...common, columnsWgsl, seaTakeOverWgsl],
      [params, this.columns, this.heights, this.flows, beds],
    );
    this.#moveFlows = createStage(
      device,
      'sea flows',
      [...common, columnsWgsl, stirWgsl, seaFlowsWgsl],
      [params, this.columns, this.heights, this.flows, beds],
    );
    this.#moveHeights = createStage(
      device,
      'sea heights',
      [...common, columnsWgsl, seaHeightsWgsl],
      [params, this.columns, this.flows, this.heights, beds],
    );
    this.#moveSolids = createStage(
      device,
      'sea solids',
      [...common, columnsWgsl, swell, colliderStructWgsl, colliderWgsl, seaSolidsWgsl],
      [params, colliders, this.heights, this.swells, beds, this.columns],
    );
    if (sources.hasSeabed) {
      const buffer = createBuffer('tide', TIDE_BYTES);
      const inlets = createBuffer('inlets', this.#columnCount * Uint32Array.BYTES_PER_ELEMENT);
      this.#tide = {
        buffer,
        inlets,
        measure: createStage(
          device,
          'measure tide',
          [...common, colliderStructWgsl, colliderWgsl, tideWgsl, measureTideWgsl],
          [params, this.columns, beds, colliders, buffer, inlets],
        ),
        plan: createStage(device, 'plan tide', [tideWgsl, planTideWgsl], [params, buffer]),
        follow: createStage(
          device,
          'follow tide',
          [...common, format.wgsl, format.storeWgsl, tideWgsl, followTideWgsl],
          [params, particles, this.columns, buffer, inlets],
        ),
      };
    } else {
      this.#tide = null;
    }
    this.#sumColumns = createStage(
      device,
      'sum columns',
      [...common, colliderStructWgsl, colliderWgsl, columnSumWgsl, sumColumnsWgsl],
      [params, grid, this.#columnSums, beds, this.columns, colliders],
    );
    this.#measureColumns = createStage(
      device,
      'sea columns',
      [...common, columnSumWgsl, seaColumnsWgsl],
      [params, this.#columnSums, this.columns, beds],
    );
    this.#drawMap = createStage(
      device,
      'sea map',
      [...common, columnsWgsl, swell, seaMapWgsl],
      [params, this.columns, this.heights, this.swells, this.map.createView(), beds],
    );
  }

  /** Call when the tank has moved, before `moveWindow`. */
  markBedsOld(): void {
    this.#bedsAreOld = true;
  }

  /** Call when an extension has changed the land. From then on, the tide makes up for it. */
  noticeSeabed(): void {
    this.#bedsAreOld = this.#landChanges = true;
  }

  /** Call before anything else in a frame. */
  prepare(pass: GPUComputePassEncoder): void {
    if (this.#bedsAreOld) runStage(pass, this.#layBeds, this.#cellCount);
    this.#bedsAreOld = false;
  }

  /** Call when the window has moved, before `moveWindow`. */
  expectArrivals(encoder: GPUCommandEncoder): void {
    encoder.clearBuffer(this.#arrivals);
  }

  /** Call when the window has moved, before anything else reads the particles. */
  moveWindow(pass: GPUComputePassEncoder, particleCount: number): void {
    runStage(pass, this.#takeOver, this.#cellCount);
    runStage(pass, this.#moveWindow, particleCount);
  }

  /** Call instead of it after water was poured in, to take it out of hulls. */
  leaveHulls(pass: GPUComputePassEncoder, particleCount: number): void {
    runStage(pass, this.#moveWindow, particleCount);
  }

  substep(pass: GPUComputePassEncoder): void {
    runStage(pass, this.#moveFlows, this.#cellCount);
    runStage(pass, this.#moveHeights, this.#cellCount);
    runStage(pass, this.#moveSolids);
  }

  /** Call once per frame, after the substeps. */
  finish(pass: GPUComputePassEncoder, particleCount: number): void {
    runStage(pass, this.#sumColumns, this.#columnCount);
    runStage(pass, this.#measureColumns, this.#columnCount);
    if (this.#tide && this.#landChanges) {
      runStage(pass, this.#tide.measure, this.#columnCount);
      runStage(pass, this.#tide.plan);
      runStage(pass, this.#tide.follow, particleCount);
    }
    runStage(pass, this.#drawMap, this.#cellCount);
  }

  clear(): void {
    const encoder = this.#device.createCommandEncoder({ label: 'clear sea' });
    for (const buffer of [this.columns, this.heights, this.flows]) encoder.clearBuffer(buffer);
    if (this.#tide) encoder.clearBuffer(this.#tide.buffer);
    this.#device.queue.submit([encoder.finish()]);
  }

  destroy(): void {
    const { heights, flows } = this;
    for (const buffer of [
      this.#columnSums,
      this.columns,
      heights,
      flows,
      this.#beds,
      this.#arrivals,
    ]) {
      buffer.destroy();
    }
    this.#tide?.buffer.destroy();
    this.#tide?.inlets.destroy();
    this.swells.destroy();
    this.map.destroy();
  }
}

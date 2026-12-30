import { afterEach, describe, expect, it } from 'vitest';
import type { Collider } from '../../src/simulation/collider';
import type { FluidSimulation } from '../../src/simulation/fluid-simulation';
import {
  createSimulation,
  device,
  pour,
  readBuffer,
  readParticles,
  run,
  syncColliders,
} from './harness';

const LEVEL = 0.4;
/** Numbers per column in the buffer, see `Column` in sea.wgsl. */
const COLUMN = 5;

describe.skipIf(!device)('water that nothing has disturbed', () => {
  let simulation: FluidSimulation;
  afterEach(() => simulation.destroy());

  /** A beach that rises out of the sea towards larger z. */
  function createBeach(slope = 0.4): void {
    simulation = createSimulation(
      {
        tank: { width: 8, height: 0.8, depth: 8 },
        cells: 20_000,
        window: { width: 2.4, depth: 2.4, edge: 0.5 },
        isEndless: true,
        windowStep: 4,
      },
      { seabed: { width: 30, depth: 30, height: (_, z) => Math.max(slope * (z + 0.2), 0) } },
    );
    // Out at sea, where nothing is in its way.
    simulation.moveWindow([-1, -3]);
    const { min, max } = simulation.coveredArea;
    pour(simulation, min, [max[0], LEVEL, max[2]]);
    simulation.moveWindow([0, 0]);
  }

  /** The largest value of one number of all columns. */
  async function mostOf(field: 'height' | 'unrest'): Promise<number> {
    const data = await readBuffer(simulation.device, simulation.sea!.columns);
    const values = data.filter((_, i) => i % COLUMN === (field === 'height' ? 0 : 4));
    return Math.max(...values.map(Math.abs));
  }

  /** In metres. */
  async function highestWave(): Promise<number> {
    const data = await readBuffer(simulation.device, simulation.sea!.heights);
    const heights = data.filter((_, i) => i % 2 === 0);
    return Math.max(...heights.map(Math.abs)) * simulation.config.cellSize;
  }

  it.each([0.15, 0.4, 0.8, 1.6])('stays flat on a beach with a slope of %f', async (slope) => {
    createBeach(slope);
    simulation.moveWindow([-1, -3]);
    for (let i = 1; i <= 60; i++) {
      simulation.moveWindow([-1, -3 + i * 0.05]);
      await run(simulation, 0.05);
    }
    expect(await mostOf('unrest')).toBe(0);
    expect(await highestWave()).toBeLessThan(1e-3);
  });

  it('stays flat when the window comes to a beach and a boat', async () => {
    createBeach();
    const boat: Collider = {
      shape: 'boat',
      model: 'workboat',
      position: [3, 0.41, -0.7],
      size: [0.9, 0.3, 0.35],
      density: 300,
    };
    simulation.setColliders([boat], 0);
    simulation.moveWindow([-1, 0]);
    // Finds its balance while it is still outside.
    await run(simulation, 3);
    await syncColliders(simulation);
    const before = boat.position[1];
    for (let i = 1; i <= 80; i++) {
      simulation.moveWindow([-1 + i * 0.05, 0]);
      await run(simulation, 0.05);
    }
    await syncColliders(simulation);
    expect(await mostOf('unrest')).toBe(0);
    expect(await mostOf('height')).toBeLessThan(1e-3);
    expect(await highestWave()).toBeLessThan(1e-3);
    expect(boat.position[1]).toBeCloseTo(before, 2);
  });

  it('does not burst when the window jumps along a coast again and again', async () => {
    createBeach();
    const places = [
      [0, -0.3],
      [1.3, 0.4],
      [-0.2, 0],
      [1, -0.9],
      [-0.4, 0.2],
      [0.9, 0.3],
    ] as const;
    for (const place of places) {
      simulation.moveWindow(place);
      await run(simulation, 0.4);
      const { positions } = await readParticles(simulation);
      expect(Math.max(...positions.map(([, y]) => y))).toBeLessThan(LEVEL);
    }
  });

  it('has no bumps where the window has moved over it', async () => {
    simulation = createSimulation(
      {
        tank: { width: 40, height: 1, depth: 20 },
        cells: 60_000,
        window: { width: 5, depth: 4, edge: 0.4 },
        isEndless: true,
        windowStep: 4,
      },
      { seabed: { width: 80, depth: 80, height: (x) => (x < -30 ? 1 : 0) } },
    );
    simulation.moveWindow([-8, -3]);
    const { min, max } = simulation.coveredArea;
    pour(simulation, min, [max[0], 0.63, max[2]]);
    // Far enough for all of the water to come in anew.
    for (let i = 1; i <= 60; i++) {
      simulation.moveWindow([-8 + i * 0.15, -3]);
      await run(simulation, 1 / 60);
    }

    const { cellSize } = simulation.config;
    const area = simulation.coveredArea;
    const { positions } = await readParticles(simulation);
    // Particles in blocks of 2 x 2 cells, away from the edge.
    const block = 2 * cellSize;
    const [columns, rows] = [24, 16];
    const [left, back] = [area.min[0] + 0.8, area.min[2] + 0.8];
    const counts = new Array<number>(columns * rows).fill(0);
    for (const [x, y, z] of positions) {
      const [column, row] = [Math.floor((x - left) / block), Math.floor((z - back) / block)];
      if (y <= 0 || column < 0 || column >= columns || row < 0 || row >= rows) continue;
      counts[column + columns * row]! += 1;
    }
    const mean = counts.reduce((sum, count) => sum + count, 0) / counts.length;
    expect(mean).toBeGreaterThan(0);
    for (const count of counts) expect(Math.abs(count / mean - 1)).toBeLessThan(0.03);
  });

  it('wakes up at the same speed at any frame rate', async () => {
    const awake: number[] = [];
    for (const substeps of [4, 1]) {
      if (awake.length > 0) simulation.destroy();
      createBeach();
      const ball: Collider = { shape: 'sphere', position: [-1.1, 0.4, -0.9], radius: 0.1 };
      const frames = 48 / substeps;
      for (let i = 0; i < frames; i++) {
        // Up and down at the left side of the window.
        const y = 0.4 + 0.05 * Math.sin((i / frames) * 12);
        const elapsed = substeps * simulation.config.timeStep;
        ball.position = [-1.1, y, -0.9];
        simulation.setColliders([ball], elapsed);
        await run(simulation, elapsed);
      }
      const data = await readBuffer(simulation.device, simulation.sea!.columns);
      awake.push(data.filter((value, i) => i % COLUMN === 4 && value > 0.3).length);
    }
    const [few, many] = awake as [number, number];
    expect(few).toBeGreaterThan(50);
    expect(many / few).toBeGreaterThan(0.7);
    expect(many / few).toBeLessThan(1.3);
  });

  it('moves once a boat does', async () => {
    createBeach();
    const boat = {
      shape: 'boat' as const,
      model: 'workboat' as const,
      position: [-0.6, 0.41, -0.7] as [number, number, number],
      size: [0.9, 0.3, 0.35] as const,
    };
    for (let i = 0; i < 20; i++) {
      boat.position = [-0.6 + i * 0.05, 0.41, -0.7];
      simulation.setColliders([boat], 0.05);
      await run(simulation, 0.05);
    }
    expect(await mostOf('unrest')).toBeGreaterThan(0.9);
    expect(await mostOf('height')).toBeGreaterThan(0.3);
  });

  it('is disturbed by water that falls into it', async () => {
    createBeach();
    await run(simulation, 0.2);
    expect(await mostOf('unrest')).toBe(0);
    simulation.addParticles(
      new Float32Array(
        Array.from({ length: 600 }, (_, i) => [
          0.03 * (i % 10),
          0.6 + 0.03 * Math.floor(i / 100),
          -0.7 + 0.03 * (Math.floor(i / 10) % 10),
        ]).flat(),
      ),
    );
    await run(simulation, 0.5);
    expect(await mostOf('unrest')).toBeGreaterThan(0.5);
  });
});

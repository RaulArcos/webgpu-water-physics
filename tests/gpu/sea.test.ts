import { afterEach, describe, expect, it } from 'vitest';
import type { Vec3 } from '../../src/math/vec3';
import type { Collider } from '../../src/simulation/collider';
import type { FluidSimulation, SolverOptions } from '../../src/simulation/fluid-simulation';
import { FoamLayout } from '../../src/simulation/layouts';
import {
  createSimulation,
  device,
  mean,
  pour,
  readBuffer,
  readFoam,
  readParticles,
  run,
  syncColliders,
} from './harness';

describe.skipIf(!device)('a sea around the particles', () => {
  let simulation: FluidSimulation;
  afterEach(() => simulation.destroy());

  function createSea(gravity: Vec3 = [0, -9.81, 0], solver?: SolverOptions): void {
    simulation = createSimulation(
      {
        tank: { width: 8, height: 0.8, depth: 4 },
        cells: 12_000,
        gravity,
        window: { width: 2.4, depth: 2, edge: 0.5 },
      },
      solver,
    );
    const { min, max } = simulation.coveredArea;
    pour(simulation, min, [max[0], 0.4, max[2]]);
  }

  /** Height of the sea in metres at every cell, row by row along x. */
  async function readHeights(): Promise<number[]> {
    const data = await readBuffer(simulation.device, simulation.sea!.heights);
    return Array.from(
      data.filter((_, i) => i % 2 === 0),
      (h) => h * simulation.config.cellSize,
    );
  }

  it('stays flat and still', async () => {
    createSea();
    await run(simulation, 3);
    expect(Math.max(...(await readHeights()).map(Math.abs))).toBeLessThan(0.01);
    const { speeds } = await readParticles(simulation);
    expect(mean(speeds)).toBeLessThan(0.05);
  });

  it('takes over the waves of the particles', async () => {
    createSea();
    await run(simulation, 1);
    // Something heavy falls in.
    simulation.setColliders(
      [{ shape: 'sphere', position: [0, 0.7, 0], radius: 0.25, density: 3000 }],
      0,
    );
    await run(simulation, 0.8);
    const heights = await readHeights();
    const [width, , depth] = simulation.config.worldSize;
    // Well outside the window, on all sides of it.
    for (const [x, z] of [
      [0.28, 0.5],
      [0.72, 0.5],
    ] as const) {
      const row = Math.floor(depth * z) * width;
      const near = heights.slice(row + Math.floor(width * x) - 4, row + Math.floor(width * x) + 4);
      expect(Math.max(...near.map(Math.abs))).toBeGreaterThan(0.004);
    }
    // Waves neither blow up nor carry a lot of water away.
    expect(Math.max(...heights.map(Math.abs))).toBeLessThan(0.2);
  });

  it('carries foam along where there are no particles', async () => {
    // Bubbles that a test puts there are in no list.
    createSea([0, -9.81, 0], { liveFoamOnly: false });
    const { max } = simulation.coveredArea;
    await run(simulation, 0.1);
    const { config, foam, sea } = simulation;
    const { cellSize, tankOrigin, timeStep } = config;
    // The whole sea flows at 1 m/s.
    const flows = new Float32Array(sea!.flows.size / 4).map((_, i) =>
      i % 2 === 0 ? timeStep / cellSize : 0,
    );
    simulation.device.queue.writeBuffer(sea!.flows, 0, flows);
    const start = max[0] + 0.5;
    const bubble = new Float32Array(FoamLayout.size / 4);
    bubble.set([start, 0.4, 0].map((metres, axis) => (metres - tankOrigin[axis]!) / cellSize));
    bubble[FoamLayout.offsets.life / 4] = 5;
    simulation.device.queue.writeBuffer(foam.buffer, 0, bubble);
    await run(simulation, 0.5);
    const [there] = await readFoam(simulation);
    expect(there![0] - start).toBeGreaterThan(0.3);
    expect(there![0] - start).toBeLessThan(0.7);
  });

  it('moves the window without disturbing still water', async () => {
    createSea();
    await run(simulation, 1);
    const { cellSize } = simulation.config;
    for (let i = 1; i <= 20; i++) {
      simulation.moveWindow([i * 2 * cellSize, 0]);
      await run(simulation, 0.03);
    }
    const { positions, speeds } = await readParticles(simulation);
    const { min, max } = simulation.coveredArea;
    expect(min[0]).toBeGreaterThan(0);
    for (const [x, , z] of positions) {
      if (!(x >= min[0] && x <= max[0] && z >= min[2] && z <= max[2])) {
        expect.fail(`particle left the window: ${x}, ${z}`);
      }
    }
    expect(mean(speeds)).toBeLessThan(0.1);
    expect(Math.max(...(await readHeights()).map(Math.abs))).toBeLessThan(0.03);
  });

  it('sloshes when the tank is tilted', async () => {
    createSea([1, -9.81, 0]);
    await run(simulation, 0.8);
    const heights = await readHeights();
    const width = simulation.config.worldSize[0];
    expect(heights[width - 1]).toBeGreaterThan(0.03);
    expect(heights[0]).toBeLessThan(-0.03);
    // Water is neither made nor lost.
    expect(Math.abs(mean(heights))).toBeLessThan(0.004);
  });

  it.each([
    ['at sea', 3],
    ['among the particles', 0],
    ['at the edge', 1.2],
  ])('floats a ball %s', async (_, x) => {
    createSea();
    const ball: Collider = { shape: 'sphere', position: [x, 0.45, 0], radius: 0.2, density: 500 };
    simulation.setColliders([ball], 0);
    await run(simulation, 5);
    await syncColliders(simulation);
    // Half as dense as water, so half of it is under water.
    expect(Math.abs(ball.position[1] - simulation.waterDepth)).toBeLessThan(0.03);
    expect(Math.abs(ball.position[0] - x)).toBeLessThan(0.35);
  });
});

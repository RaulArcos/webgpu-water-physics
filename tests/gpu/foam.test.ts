import { afterEach, describe, expect, it } from 'vitest';
import type { FluidSimulation } from '../../src/simulation/fluid-simulation';
import { createSimulation, device, pour, readFoam, run } from './harness';

describe.skipIf(!device)('foam', () => {
  let simulation: FluidSimulation;
  afterEach(() => simulation.destroy());

  it('does not appear on still water', async () => {
    simulation = createSimulation({ cells: 15_000 });
    pour(simulation, simulation.config.tankOrigin, [0.5, 0.4, 0.25]);
    await run(simulation, 2);
    expect(await readFoam(simulation)).toHaveLength(0);
  });

  it('comes from a breaking wave, stays in the tank and goes away', async () => {
    simulation = createSimulation({ tank: { width: 2, height: 1, depth: 0.5 }, cells: 20_000 });
    pour(simulation, simulation.config.tankOrigin, [-0.4, 0.8, 0.25]);
    await run(simulation, 1.5);
    const foam = await readFoam(simulation);
    expect(foam.length).toBeGreaterThan(300);
    const { tank } = simulation.config;
    for (const [x, y, z] of foam) {
      expect(Math.abs(x)).toBeLessThanOrEqual(tank.width / 2 + 1e-3);
      expect(y).toBeGreaterThanOrEqual(0);
      expect(Math.abs(z)).toBeLessThanOrEqual(tank.depth / 2 + 1e-3);
    }

    await run(simulation, 8);
    expect((await readFoam(simulation)).length).toBeLessThan(foam.length / 4);
  });

  it('can be turned off', async () => {
    simulation = createSimulation({ tank: { width: 2, height: 1, depth: 0.5 }, cells: 20_000 });
    pour(simulation, simulation.config.tankOrigin, [-0.4, 0.8, 0.25]);
    await run(simulation, 1);
    simulation.foam.enabled = false;
    expect(await readFoam(simulation)).toHaveLength(0);
    await run(simulation, 0.5);
    expect(await readFoam(simulation)).toHaveLength(0);
  });

  it('is removed when the water is', async () => {
    simulation = createSimulation({ tank: { width: 2, height: 1, depth: 0.5 }, cells: 20_000 });
    pour(simulation, simulation.config.tankOrigin, [-0.4, 0.8, 0.25]);
    await run(simulation, 1);
    simulation.clear();
    expect(await readFoam(simulation)).toHaveLength(0);
  });
});

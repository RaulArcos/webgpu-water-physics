import { afterEach, describe, expect, it } from 'vitest';
import type { FluidSimulation } from '../../src/simulation/fluid-simulation';
import { createSimulation, device, mean, pour, readParticles, run } from './harness';

const TANK = { width: 2, height: 0.6, depth: 0.5 };

describe.skipIf(!device)('stream', () => {
  let simulation: FluidSimulation;
  afterEach(() => simulation.destroy());

  function createStream(speed: number): void {
    simulation = createSimulation({ tank: TANK, isLooped: true });
    pour(simulation, simulation.config.tankOrigin, [1, 0.3, 0.25]);
    simulation.setStream(speed);
  }

  it('gets still water up to speed and keeps it there', async () => {
    createStream(1);
    await run(simulation, 6);
    const { speeds, positions } = await readParticles(simulation);
    expect(mean(speeds)).toBeGreaterThan(0.9);
    expect(mean(speeds)).toBeLessThan(1.1);
    // The surface stays level instead of piling up at one end.
    const half = (sign: number) => mean(positions.filter((p) => p[0] * sign > 0).map((p) => p[1]));
    expect(Math.abs(half(1) - half(-1))).toBeLessThan(0.02);
  });

  it('does not disturb still water at the seam', async () => {
    createStream(0);
    await run(simulation, 3);
    const { speeds, positions } = await readParticles(simulation);
    expect(mean(speeds)).toBeLessThan(0.03);
    expect(Math.max(...positions.map((p) => p[1]))).toBeLessThan(0.36);
  });
});

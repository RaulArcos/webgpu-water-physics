import { describe, expect, it } from 'vitest';
import type { FluidSimulation } from '../../src/simulation/fluid-simulation';
import { createSimulation, device, mean, pour, readParticles, run } from './harness';

/** Swirls as wide as 8 cells, side by side in a pool. In metres. */
const WAVE_LENGTH = 0.5;
const SPEED = 0.2;

function createPool(keepSwirls: boolean): FluidSimulation {
  const simulation = createSimulation(
    { tank: { width: 1, height: 0.5, depth: 1 }, cells: 16_384, fillDepth: 0.25 },
    { keepSwirls, compactParticles: true },
  );
  pour(simulation, [-0.5, 0, -0.5], [0.5, 0.25, 0.5]);
  return simulation;
}

async function startSwirls(simulation: FluidSimulation): Promise<void> {
  const { positions, ids } = await readParticles(simulation);
  const { config, format, particleBuffer } = simulation;
  const speed = (SPEED * config.timeStep) / config.cellSize;
  const wave = (2 * Math.PI) / WAVE_LENGTH;
  const words = new Uint32Array(positions.length * 4);
  const velocities = new Float32Array(words.buffer);
  positions.forEach(([x, , z], i) => {
    const [a, b] = [wave * (x + 0.5), wave * (z + 0.5)];
    velocities.set(
      [speed * Math.sin(a) * Math.cos(b), 0, -speed * Math.cos(a) * Math.sin(b)],
      4 * i,
    );
    words[4 * i + 3] = ids[i]!;
  });
  simulation.device.queue.writeBuffer(particleBuffer, format.capacity * 16, words);
}

const energyOf = async (simulation: FluidSimulation) =>
  mean((await readParticles(simulation)).speeds.map((speed) => speed ** 2));

describe.skipIf(!device)('keepSwirls', () => {
  it('lets swirls last several times longer', async () => {
    const left: number[] = [];
    for (const keepSwirls of [false, true]) {
      const simulation = createPool(keepSwirls);
      await run(simulation, 1);
      await startSwirls(simulation);
      const before = await energyOf(simulation);
      await run(simulation, 1.25);
      left.push((await energyOf(simulation)) / before);
      simulation.destroy();
    }
    const [without, withIt] = left as [number, number];
    expect(withIt).toBeGreaterThan(3 * without);
    expect(withIt).toBeLessThan(1);
  });

  it('lets still water come to rest all the same', async () => {
    const simulation = createPool(true);
    await run(simulation, 6);
    const { speeds } = await readParticles(simulation);
    simulation.destroy();
    expect(Math.sqrt(mean(speeds.map((speed) => speed ** 2)))).toBeLessThan(0.005);
  });
});

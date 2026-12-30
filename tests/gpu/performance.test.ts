import { afterEach, describe, expect, it } from 'vitest';
import { createRandom } from '../../src/math/random';
import type { FluidSimulation } from '../../src/simulation/fluid-simulation';
import { PrefixSum } from '../../src/simulation/prefix-sum';
import {
  createSimulation,
  device,
  mean,
  pour,
  readBuffer,
  readFoam,
  readParticles,
  run,
} from './harness';

describe.skipIf(!device)('PrefixSum', () => {
  it.each([1, 64, 65, 5000, 300_000])('adds up %i values', async (length) => {
    const random = createRandom(1);
    const values = Uint32Array.from({ length }, () => Math.floor(random() * 5));
    const buffer = device!.createBuffer({
      size: values.byteLength,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
    });
    device!.queue.writeBuffer(buffer, 0, values);
    const sum = new PrefixSum(device!, buffer, length);
    const encoder = device!.createCommandEncoder();
    const pass = encoder.beginComputePass();
    sum.run(pass);
    pass.end();
    device!.queue.submit([encoder.finish()]);

    const result = new Uint32Array((await readBuffer(device!, buffer)).buffer);
    let expected = 0;
    const wrong = values.findIndex((value, i) => {
      const isWrong = result[i] !== expected;
      expected += value;
      return isWrong;
    });
    expect(wrong).toBe(-1);
    sum.destroy();
    buffer.destroy();
  });
});

describe.skipIf(!device)('faster ways to store and step particles', () => {
  let simulation: FluidSimulation;
  afterEach(() => simulation.destroy());

  it.each([false, true])(
    'sorts without losing a particle (compact: %s)',
    async (compactParticles) => {
      simulation = createSimulation({ cells: 10_000 }, { compactParticles });
      simulation.sortInterval = 1;
      pour(simulation, [-0.5, 0, -0.25], [-0.1, 0.8, 0.25]);
      await run(simulation, 0.5);
      const { ids, positions } = await readParticles(simulation);
      expect(ids).not.toEqual(ids.toSorted((a, b) => a - b));
      expect(new Set(ids).size).toBe(simulation.particleCount);
      // Neighbours in memory are now neighbours in the water.
      const gaps = positions.slice(1).map((p, i) => Math.abs(p[1] - positions[i]![1]));
      expect(mean(gaps)).toBeLessThan(simulation.config.cellSize);
    },
  );

  it('still reuses the oldest particles after sorting', async () => {
    simulation = createSimulation({ maxFill: 0.05, cells: 10_000 });
    simulation.sortInterval = 1;
    const { maxParticles } = simulation.config;
    pour(simulation, [-0.5, 0, -0.25], [0.5, 0.2, 0.25]);
    expect(simulation.particleCount).toBe(maxParticles);
    await run(simulation, 0.2);
    const before = await readParticles(simulation);
    const oldest = (before.ids.indexOf(Math.max(...before.ids)) + 1) % maxParticles;
    expect(oldest).toBeGreaterThanOrEqual(0);

    // High up in the air, where there was nothing before.
    simulation.addParticles(
      new Float32Array(30 * 3).fill(0.2).map((v, i) => (i % 3 === 1 ? 0.9 : v)),
    );
    const { positions, ids } = await readParticles(simulation);
    const added = ids.filter((_, i) => positions[i]![1] > 0.85);
    expect(added).toHaveLength(30);
    expect(new Set(ids).size).toBe(maxParticles);
  });

  it.each([
    ['compact particles', {}, { compactParticles: true }],
    ['long steps', { stepSize: 0.65, maxWaterDepth: 0.4 }, {}],
    ['both', { stepSize: 0.65, maxWaterDepth: 0.4 }, { compactParticles: true }],
  ])('keeps a pool still with %s', async (_, config, solver) => {
    simulation = createSimulation({ cells: 15_000, ...config }, solver);
    simulation.sortInterval = 4;
    pour(simulation, simulation.config.tankOrigin, [0.5, 0.4, 0.25]);
    await run(simulation, 3);
    const { positions, speeds } = await readParticles(simulation);
    expect(mean(speeds)).toBeLessThan(0.05);
    const expected = simulation.waterDepth / 2;
    expect(Math.abs(mean(positions.map((p) => p[1])) - expected)).toBeLessThan(0.05 * expected);
  });

  it('settles a dam break with everything on', async () => {
    simulation = createSimulation(
      { cells: 15_000, stepSize: 0.65, maxWaterDepth: 0.8 },
      { compactParticles: true, maxFoam: 2000 },
    );
    simulation.sortInterval = 4;
    simulation.findsSurface = true;
    pour(simulation, [-0.5, 0, -0.25], [-0.1, 0.8, 0.25]);
    await run(simulation, 6);
    const { positions, relativeDensity } = await readParticles(simulation);
    expect(Math.abs(mean(positions.map((p) => p[0])))).toBeLessThan(0.05);
    expect(Math.max(...relativeDensity)).toBeLessThan(1.7);
  });
});

describe.skipIf(!device)('lists of what is worth drawing', () => {
  let simulation: FluidSimulation;
  afterEach(() => simulation.destroy());

  it('lists the surface, but not what is inside the water', async () => {
    simulation = createSimulation({ cells: 40_000 });
    simulation.findsSurface = true;
    pour(simulation, simulation.config.tankOrigin, [0.5, 0.6, 0.25]);
    await run(simulation, 0.2);
    const data = new Uint32Array(
      (await readBuffer(simulation.device, simulation.surface.buffer)).buffer,
    );
    const [count, list] = [data[1]!, data.subarray(8)];
    const { positions } = await readParticles(simulation);
    const listed = new Set(list.slice(0, count));
    expect(listed.size).toBe(count);
    expect(count).toBeLessThan(simulation.particleCount / 2);

    const top = Math.max(...positions.map((p) => p[1]));
    positions.forEach(([x, y, z], i) => {
      const isInside = Math.abs(x) < 0.4 && y > 0.1 && y < 0.4 && Math.abs(z) < 0.15;
      if (isInside && listed.has(i)) expect.fail(`listed a particle at ${x}, ${y}, ${z}`);
      if (y > top - simulation.config.cellSize / 2 && !listed.has(i)) {
        expect.fail(`left out a particle at ${x}, ${y}, ${z}`);
      }
    });
  });

  it('lists loose drops in pieces, but only close to the camera', async () => {
    simulation = createSimulation({ cells: 40_000 });
    simulation.findsSurface = true;
    // Too far apart to touch.
    simulation.addParticles(new Float32Array([-0.3, 0.5, 0, 0, 0.5, 0, 0.3, 0.5, 0]));
    const countFrom = async (distance: number) => {
      simulation.surface.setViewer([0, 0, 0], distance);
      await run(simulation, 0.02);
      const data = await readBuffer(simulation.device, simulation.surface.buffer);
      return new Uint32Array(data.buffer)[1];
    };
    expect(await countFrom(1000)).toBe(3 * 8);
    expect(await countFrom(1)).toBe(3);
  });

  it.each([true, false])('lists each bubble once (live only: %s)', async (liveFoamOnly) => {
    simulation = createSimulation(
      { tank: { width: 2, height: 1, depth: 0.5 }, cells: 20_000 },
      // Small enough to go around the ring more than once.
      { liveFoamOnly, maxFoam: 500 },
    );
    pour(simulation, simulation.config.tankOrigin, [-0.4, 0.8, 0.25]);
    await run(simulation, 2);
    const alive = (await readFoam(simulation)).length;
    const words = new Uint32Array(
      (await readBuffer(simulation.device, simulation.foam.list)).buffer,
    );
    const [, count, , , start] = words;
    const places = words.slice(7 + start!, 7 + start! + count!);
    expect(alive).toBeGreaterThan(100);
    expect(count).toBe(alive);
    expect(new Set(places).size).toBe(alive);
  });
});

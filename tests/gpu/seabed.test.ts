import { afterEach, describe, expect, it } from 'vitest';
import type { FluidSimulation } from '../../src/simulation/fluid-simulation';
import { createSimulation, device, pour, readBuffer, run } from './harness';

const LEVEL = 0.4;

describe.skipIf(!device)('land in an endless sea', () => {
  let simulation: FluidSimulation;
  afterEach(() => simulation.destroy());

  /** Dry land where x is above 3, with a steep coast. */
  function createCoast(windowStep = 4): void {
    simulation = createSimulation(
      {
        tank: { width: 8, height: 0.8, depth: 8 },
        cells: 12_000,
        window: { width: 2.4, depth: 2, edge: 0.5 },
        isEndless: true,
        windowStep,
      },
      { seabed: { width: 20, depth: 20, height: (x) => (x > 3 ? 0.6 : 0) } },
    );
    const { min, max } = simulation.coveredArea;
    pour(simulation, min, [max[0], LEVEL, max[2]]);
  }

  /** World x and the height of every particle, below zero for parked ones. */
  async function readHeights(): Promise<{ x: number; y: number }[]> {
    const { config, drift, particleBuffer, particleCount } = simulation;
    const data = await readBuffer(simulation.device, particleBuffer);
    return Array.from({ length: particleCount }, (_, i) => ({
      x: data[4 * i]! * config.cellSize + config.tankOrigin[0] + drift[0],
      y: data[4 * i + 1]! * config.cellSize,
    }));
  }

  async function sail(from: number, to: number): Promise<void> {
    const steps = Math.ceil(Math.abs(to - from) / 0.15);
    for (let i = 1; i <= steps; i++) {
      simulation.moveWindow([from + ((to - from) * i) / steps, 0]);
      await run(simulation, 0.03);
    }
  }

  it('parks the water that would be inside of it, and brings it back', async () => {
    createCoast();
    const { particleCount } = simulation;
    await sail(0, 4.2);
    const ashore = await readHeights();
    expect(simulation.particleCount).toBe(particleCount);
    // Nothing here keeps the water off the land, so a little of it runs in.
    const inside = ashore.filter(({ x }) => x > 3.5);
    expect(inside.length).toBeGreaterThan(0.4 * particleCount);
    expect(inside.filter(({ y }) => y < 0).length / inside.length).toBeGreaterThan(0.7);

    await sail(4.2, 0);
    const atSea = await readHeights();
    // Some wait below the floor until there is room for them.
    expect(atSea.filter(({ y }) => y < 0).length / particleCount).toBeLessThan(0.04);
  });

  it('is a wall for the waves of the sea', async () => {
    createCoast();
    await sail(0, 1.5);
    const { config, sea, driftCells } = simulation;
    const [width, , depth] = config.worldSize;
    const heights = await readBuffer(simulation.device, sea!.heights);
    let highest = 0;
    for (let index = 0; index < width * depth; index++) {
      const wrap = (value: number, size: number) => ((value % size) + size) % size;
      const cell = wrap((index % width) - driftCells[0], width);
      const x = config.tankOrigin[0] + simulation.drift[0] + (cell + 0.5) * config.cellSize;
      if (x > 3.3) highest = Math.max(highest, Math.abs(heights[index * 2]!));
    }
    expect(highest).toBe(0);
  });

  const countAfloat = async () => (await readHeights()).filter(({ y }) => y >= 0).length;

  it('lets the sea flow in where land was dug away', async () => {
    createCoast();
    await sail(0, 3);
    const before = await countAfloat();
    const { width, height } = simulation.seabed.texture;
    const flat = new Float32Array(width * height * 2).fill(0);
    const layout = { bytesPerRow: width * 8 };
    simulation.device.queue.writeTexture({ texture: simulation.seabed.texture }, flat, layout, [
      width,
      height,
    ]);
    simulation.noticeSeabed();
    await run(simulation, 6);
    expect(await countAfloat()).toBeGreaterThan(1.2 * before);
  });

  it('does not take waves for a change of the level', async () => {
    createCoast();
    simulation.noticeSeabed();
    await run(simulation, 1);
    const before = await countAfloat();
    const size = [0.1, 0.4, 0.5] as const;
    for (let time = 0; time < 5; time += 1 / 30) {
      const position = [0.2 * Math.sin(7 * time), 0.4, 0] as const;
      simulation.setColliders([{ shape: 'box', position, size }], 1 / 30);
      await run(simulation, 1 / 30);
    }
    expect(Math.abs((await countAfloat()) / before - 1)).toBeLessThan(0.01);
  });

  it('keeps its water on a long way along a coast', async () => {
    simulation = createSimulation(
      {
        tank: { width: 8, height: 0.8, depth: 8 },
        cells: 12_000,
        window: { width: 2.4, depth: 2, edge: 0.5 },
        isEndless: true,
        windowStep: 4,
      },
      { seabed: { width: 40, depth: 20, height: (_, z) => Math.max(0.4 * (z + 0.2), 0) } },
    );
    simulation.moveWindow([-8, -3]);
    const { min, max } = simulation.coveredArea;
    pour(simulation, min, [max[0], LEVEL, max[2]]);
    simulation.moveWindow([-8, 0]);
    await run(simulation, 0.5);
    const countAfloat = async () => (await readHeights()).filter(({ y }) => y > 0).length;
    const before = await countAfloat();
    for (let x = -8; x < 8; x += 0.15) {
      simulation.moveWindow([x, 0]);
      await run(simulation, 0.05);
    }
    expect((await countAfloat()) / before).toBeGreaterThan(0.93);
  });

  it('moves the window by whole blocks', async () => {
    createCoast(4);
    expect(simulation.config.gridSize[0] % 4).toBe(0);
    expect(simulation.config.gridSize[2] % 4).toBe(0);
    for (const x of [0.13, 0.9, 2.27, 5.4]) {
      simulation.moveWindow([x, -x]);
      await run(simulation, 0.03);
      const [startX, startZ] = simulation.gridStart;
      expect(Math.abs(startX % 4)).toBe(0);
      expect(Math.abs(startZ % 4)).toBe(0);
    }
  });
});

import { afterEach, describe, expect, it } from 'vitest';
import type { Collider } from '../../src/simulation/collider';
import type { FluidSimulation } from '../../src/simulation/fluid-simulation';
import { createSimulation, device, mean, pour, readParticles, run } from './harness';

describe.skipIf(!device)('FluidSimulation', () => {
  let simulation: FluidSimulation;
  afterEach(() => simulation.destroy());

  it('falls at the speed of gravity', async () => {
    simulation = createSimulation();
    pour(simulation, [-0.1, 0.7, -0.1], [0.1, 0.9, 0.1]);
    const before = await readParticles(simulation);
    await run(simulation, 0.25);
    const after = await readParticles(simulation);

    const drop = mean(before.positions.map((p) => p[1])) - mean(after.positions.map((p) => p[1]));
    expect(drop).toBeCloseTo(0.5 * 9.81 * 0.25 ** 2, 2);
  });

  it('keeps the volume of a still pool', async () => {
    simulation = createSimulation();
    pour(simulation, [-0.5, 0, -0.25], [0.5, 0.4, 0.25]);
    await run(simulation, 4);
    const { positions, speeds } = await readParticles(simulation);

    // The centre of mass of an incompressible pool sits at half its depth.
    const { particleSpacing, tank } = simulation.config;
    const volume = positions.length * particleSpacing ** 3;
    const expected = volume / (tank.width * tank.depth) / 2;
    const height = mean(positions.map((p) => p[1]));
    expect(height).toBeGreaterThan(expected * 0.93);
    expect(height).toBeLessThan(expected * 1.03);
    expect(mean(speeds)).toBeLessThan(0.05);
  });

  it('stays at rest in deep water', async () => {
    const tank = { width: 14, height: 3.5, depth: 9 };
    simulation = createSimulation({
      tank,
      cells: (tank.width * tank.height * tank.depth) / 0.25 ** 3,
      maxFill: 0.95,
      stepSize: 0.65,
      fillDepth: 3,
    });
    pour(simulation, [-7, 0, -4.5], [7, 3, 4.5]);
    // Falling onto the floor sets it swinging up and down, which has to die out.
    await run(simulation, 12);
    let fastest = 0;
    for (let i = 0; i < 12; i++) {
      await run(simulation, 0.25);
      const { speeds } = await readParticles(simulation);
      fastest = Math.max(fastest, mean(speeds));
    }
    expect(fastest).toBeLessThan(0.1);
  });

  it('settles level after a dam break and stays inside the tank', async () => {
    simulation = createSimulation();
    pour(simulation, [-0.5, 0, -0.25], [-0.1, 0.8, 0.25]);
    await run(simulation, 8);
    const { positions, relativeDensity } = await readParticles(simulation);

    const { width, height, depth } = simulation.config.tank;
    for (const [x, y, z] of positions) {
      if (!(Math.abs(x) <= width / 2 && y >= 0 && y <= height && Math.abs(z) <= depth / 2)) {
        expect.fail(`particle left the tank: ${x}, ${y}, ${z}`);
      }
    }
    // The water started 0.3 m off centre. Allow for a little sloshing.
    expect(Math.abs(mean(positions.map((p) => p[0])))).toBeLessThan(0.05);
    expect(Math.max(...relativeDensity)).toBeLessThan(1.6);
  });

  it('keeps water out of colliders', async () => {
    simulation = createSimulation();
    const ball = { shape: 'sphere', position: [0, 0.15, 0], radius: 0.12 } as const;
    simulation.setColliders([ball], 0);
    pour(simulation, [-0.5, 0.3, -0.25], [0.5, 0.6, 0.25]);
    await run(simulation, 2);
    const { positions } = await readParticles(simulation);

    const nearest = Math.min(...positions.map(([x, y, z]) => Math.hypot(x, y - 0.15, z)));
    expect(nearest).toBeGreaterThan(ball.radius * 0.99);
  });

  it('comes to rest beside a wall', async () => {
    simulation = createSimulation();
    pour(simulation, [-0.5, 0, -0.25], [0, 0.3, 0.25]);
    const wall: Collider = { shape: 'box', position: [0.06, 0.4, 0], size: [0.12, 0.8, 0.6] };
    simulation.setColliders([wall], 0);
    await run(simulation, 4);
    const { positions, speeds } = await readParticles(simulation);
    const beside = positions.flatMap(([x], i) => (x > -0.05 && x < 0.01 ? [i] : []));
    const highest = Math.max(...beside.map((i) => positions[i]![1]));
    const speed = mean(beside.map((i) => speeds[i]!));
    expect(highest).toBeLessThan(0.36);
    expect(speed).toBeLessThan(0.12);
  });

  it('reuses the oldest particles once it is full', async () => {
    simulation = createSimulation({ maxFill: 0.01 });
    const { maxParticles } = simulation.config;
    simulation.addParticles(new Float32Array((maxParticles - 10) * 3).fill(0.1));
    simulation.addParticles(new Float32Array(30 * 3).fill(0.2));
    expect(simulation.particleCount).toBe(maxParticles);

    const { positions } = await readParticles(simulation);
    expect(positions.filter((p) => Math.abs(p[0] - 0.2) < 1e-4)).toHaveLength(30);
    expect(positions[19]?.[0]).toBeCloseTo(0.2);
    expect(positions[20]?.[0]).toBeCloseTo(0.1);
  });
});

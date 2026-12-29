import { afterEach, describe, expect, it } from 'vitest';
import { rotateVector, rotationAround } from '../../src/math/quaternion';
import type { Vec3 } from '../../src/math/vec3';
import type { BoxCollider, BucketCollider } from '../../src/simulation/collider';
import type { FluidSimulation } from '../../src/simulation/fluid-simulation';
import { createSimulation, device, pour, readParticles, run, syncColliders } from './harness';

const CELL = 0.2;
const WALL = 2 * CELL;

describe.skipIf(!device)('open vessels', () => {
  let simulation: FluidSimulation;
  afterEach(() => simulation.destroy());

  const inside = (positions: readonly Vec3[], { position, rotation, size }: BoxCollider) =>
    positions.filter((point) => {
      const [x, y, z] = rotateVector(
        [-rotation![0], -rotation![1], -rotation![2], rotation![3]],
        [point[0] - position[0], point[1] - position[1], point[2] - position[2]],
      );
      const [w, h, d] = [size[0] / 2 - WALL, size[1] / 2, size[2] / 2 - WALL];
      return Math.abs(x) < w && Math.abs(z) < d && y < h && y > WALL / 2 - h;
    }).length;

  function launch(): BoxCollider {
    simulation = createSimulation({
      tank: { width: 14, height: 6, depth: 8 },
      cells: (14 * 6 * 8) / CELL ** 3,
      maxWaterDepth: 3,
      maxFill: 0.5,
    });
    pour(simulation, [-7, 0, -4], [7, 1.6, 4]);
    return {
      shape: 'box',
      position: [0, 2.3, 0],
      rotation: [0, 0, 0, 1],
      size: [8, 1.5, 3.2],
      density: 240,
      hollow: true,
    };
  }

  /** Average height over a few seconds, since it bobs up and down. */
  async function height(barge: BoxCollider): Promise<number> {
    let sum = 0;
    for (let i = 0; i < 10; i++) {
      await run(simulation, 0.35);
      await syncColliders(simulation);
      sum += barge.position[1] / 10;
    }
    return sum;
  }

  it('stay dry inside while they float as deep as Archimedes says', async () => {
    const barge = launch();
    simulation.setColliders([barge], 0);
    await run(simulation, 3);
    const level = 1.52 + (0.36 * 8 * 3.2) / (14 * 8);
    const draught = level - ((await height(barge)) - 0.75);
    const { positions } = await readParticles(simulation);
    expect(inside(positions, barge)).toBeLessThan(60);
    expect(draught).toBeGreaterThan(0.24);
    expect(draught).toBeLessThan(0.48);
  });

  it('keep water that lands in them, and ride lower with it', async () => {
    const barge = launch();
    simulation.setColliders([barge], 0);
    await run(simulation, 3);
    const before = await height(barge);
    pour(simulation, [-3, 2.8, -0.9], [3, 3.2, 0.9]);
    const added = (6 * 0.4 * 1.8 * 4) / CELL ** 3;
    await run(simulation, 2);
    const after = await height(barge);
    const { positions } = await readParticles(simulation);
    expect(inside(positions, barge) / added).toBeGreaterThan(0.8);
    // 4.3 t on 25.6 m², while the rest of the sea stays the same.
    expect(after).toBeLessThan(before - 0.08);
    expect(after).toBeGreaterThan(before - 0.25);
  });

  it('scoop water up with a bucket', async () => {
    simulation = createSimulation({
      tank: { width: 6, height: 6, depth: 4 },
      cells: (6 * 6 * 4) / CELL ** 3,
      maxWaterDepth: 3,
      maxFill: 0.5,
    });
    pour(simulation, [-3, 0, -2], [3, 2, 2]);
    const bucket: BucketCollider = {
      shape: 'bucket',
      position: [0, 1, 0],
      rotation: rotationAround([0, 0, 1], 180),
      size: [1.6, 1, 1.6],
    };
    simulation.setColliders([bucket], 0);
    await run(simulation, 1);
    for (let frame = 0; frame < 150; frame++) {
      bucket.position = [0, 1 + frame * 0.02, 0];
      simulation.setColliders([bucket], 1 / 60);
      await run(simulation, 1 / 60);
    }
    simulation.setColliders([bucket], 1 / 60);
    await run(simulation, 1.5);
    const { positions } = await readParticles(simulation);
    const held = positions.filter(([, y]) => y > 3).length / (4 / CELL ** 3);
    // The outline fills about two thirds of the box around it.
    expect(held).toBeGreaterThan(0.5 * 0.66 * 1.6 * 1.6);
  });
});

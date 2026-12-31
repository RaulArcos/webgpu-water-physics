import { afterEach, describe, expect, it } from 'vitest';
import type { Collider } from '../../src/simulation/collider';
import { ColliderLayout, MAX_COLLIDERS } from '../../src/simulation/layouts';
import type { FluidSimulation } from '../../src/simulation/fluid-simulation';
import {
  createSimulation,
  device,
  mean,
  pour,
  readBuffer,
  readParticles,
  run,
  syncColliders,
} from './harness';

describe.skipIf(!device)('an endless sea', () => {
  let simulation: FluidSimulation;
  afterEach(() => simulation.destroy());

  function createSea(center: readonly [x: number, z: number] = [0, 0], isEndless = true): void {
    simulation = createSimulation({
      tank: { width: 8, height: 0.8, depth: 8 },
      cells: 12_000,
      window: { width: 2.4, depth: 2, edge: 0.5 },
      isEndless,
    });
    simulation.moveWindow(center);
    const { min, max } = simulation.coveredArea;
    pour(simulation, min, [max[0], 0.4, max[2]]);
  }

  /** Highest wave of the sea in metres, without the swell. */
  async function highestWave(): Promise<number> {
    const data = await readBuffer(simulation.device, simulation.sea!.heights);
    const heights = data.filter((_, i) => i % 2 === 0).map(Math.abs);
    return heights.reduce((a, b) => Math.max(a, b)) * simulation.config.cellSize;
  }

  const createBall = (x: number, z = 0): Collider => ({
    shape: 'sphere',
    position: [x, 0.45, z],
    radius: 0.2,
    density: 500,
  });

  it('travels past where the tank ended without disturbing still water', async () => {
    createSea();
    await run(simulation, 1);
    for (let i = 1; i <= 60; i++) {
      simulation.moveWindow([i * 0.2, i * -0.13]);
      await run(simulation, 0.03);
    }
    expect(simulation.drift[0]).toBeGreaterThan(8);
    const { min, max } = simulation.coveredArea;
    expect((min[0] + max[0]) / 2).toBeCloseTo(12, 0);
    expect((min[2] + max[2]) / 2).toBeCloseTo(-7.8, 0);

    const { positions, speeds } = await readParticles(simulation);
    for (const [x, , z] of positions) {
      if (!(x >= min[0] && x <= max[0] && z >= min[2] && z <= max[2])) {
        expect.fail(`particle left the window: ${x}, ${z}`);
      }
    }
    expect(mean(speeds)).toBeLessThan(0.1);
    expect(await highestWave()).toBeLessThan(0.03);
  });

  it('leaves solids where they are when the tank moves', async () => {
    createSea();
    const ball = createBall(0.3);
    const post: Collider = { shape: 'box', position: [-0.6, 0.3, 0.4], size: [0.2, 0.6, 0.2] };
    simulation.setColliders([ball, post], 0);
    await run(simulation, 2);
    await syncColliders(simulation);
    const before = ball.position;
    for (let i = 1; i <= 30; i++) {
      simulation.moveWindow([i * 0.2, 0]);
      await run(simulation, 0.03);
    }
    await syncColliders(simulation);
    expect(simulation.drift[0]).toBeGreaterThan(3);
    expect(Math.abs(ball.position[0] - before[0])).toBeLessThan(0.1);
    // It is now at sea, where it floats by a simpler rule. That may differ by a tenth of its height.
    expect(Math.abs(ball.position[1] - before[1])).toBeLessThan(0.08);
    const data = await readBuffer(simulation.device, simulation.colliders.buffer);
    const { cellSize, tankOrigin } = simulation.config;
    const postX =
      data[data.length / MAX_COLLIDERS]! * cellSize + tankOrigin[0] + simulation.drift[0];
    expect(postX).toBeCloseTo(-0.6, 2);
  });

  it('does not throw a solid that is put somewhere else and let go there', async () => {
    createSea();
    const ball: Collider = { shape: 'sphere', position: [40, 0.4, 0], radius: 0.15 };
    simulation.setColliders([ball], 0);
    await run(simulation, 0.05);
    ball.position = [0, 0.4, 0];
    simulation.setColliders([ball], 1 / 60);
    ball.density = 500;
    ball.position = [0, 0.4, 0];
    simulation.setColliders([ball], 1 / 60);
    await run(simulation, 0.5);
    await syncColliders(simulation);
    expect(Math.hypot(ball.position[0], ball.position[2])).toBeLessThan(0.1);
  });

  it('works the same very far away', async () => {
    const floatAt = async (x: number) => {
      createSea([x, 0]);
      const ball = createBall(x);
      simulation.setColliders([ball], 0);
      await run(simulation, 4);
      await syncColliders(simulation);
      expect(Math.abs(ball.position[0] - x)).toBeLessThan(0.35);
      return ball.position[1];
    };
    const near = await floatAt(0);
    simulation.destroy();
    // At any distance, a ball this small may rest almost 3 cm lower for a while, half a cell.
    expect(Math.abs((await floatAt(1_000_000)) - near)).toBeLessThan(0.04);
  });

  it('lets waves leave instead of bouncing them back', async () => {
    /** How much the sea still moves some time after something heavy fell in. */
    const motionLeft = async (isEndless: boolean) => {
      createSea([0, 0], isEndless);
      await run(simulation, 1);
      simulation.setColliders(
        [{ shape: 'sphere', position: [0, 0.7, 0], radius: 0.25, density: 3000 }],
        0,
      );
      await run(simulation, 6);
      const data = await readBuffer(simulation.device, simulation.sea!.heights);
      return mean(Array.from(data.filter((_, i) => i % 2 === 1).map((rate) => rate * rate)));
    };
    const walled = await motionLeft(false);
    simulation.destroy();
    expect(await motionLeft(true)).toBeLessThan(0.25 * walled);
  });

  it('has no floor or lid that a solid could hit', async () => {
    createSea();
    const sinking: Collider = {
      shape: 'sphere',
      position: [-0.6, 0.45, 0],
      radius: 0.15,
      density: 5000,
    };
    // Taller than the tank.
    const buoy: Collider = {
      shape: 'box',
      position: [0.5, 0.75, 0],
      size: [0.4, 1.2, 0.4],
      density: 100,
    };
    simulation.setColliders([sinking, buoy], 0);
    await run(simulation, 0.05);
    await syncColliders(simulation);
    expect(buoy.position[1]).toBeGreaterThan(0.65);
    await run(simulation, 2);
    await syncColliders(simulation);
    expect(sinking.position[1]).toBeLessThan(0);
  });

  it('knows how fast the swell raises a solid', async () => {
    createSea();
    simulation.setSwells([{ height: 0.2, length: 5, direction: [1, 0] }]);
    simulation.setColliders([createBall(30)], 0);
    await run(simulation, 1);
    const { offsets } = ColliderLayout;
    const read = async () => {
      const data = await readBuffer(simulation.device, simulation.colliders.buffer);
      return { lift: data[offsets.lift / 4]!, rise: data[offsets.rise / 4]! };
    };
    const rises: number[] = [];
    const errors: number[] = [];
    for (let i = 0; i < 12; i++) {
      const before = await read();
      await run(simulation, simulation.config.timeStep);
      const after = await read();
      rises.push(Math.abs(before.rise));
      errors.push(Math.abs(after.lift - before.lift - before.rise));
      await run(simulation, 0.1);
    }
    expect(Math.max(...errors)).toBeLessThan(0.1 * Math.max(...rises));
  });

  it('keeps a solid on the swell when its force changes between substeps', async () => {
    createSea();
    simulation.setSwells([{ height: 0.2, length: 5, direction: [1, 0] }]);
    const ball = createBall(0);
    simulation.setColliders([ball], 0);
    await run(simulation, 1);
    const before = await readBuffer(simulation.device, simulation.colliders.buffer);
    // On a fast screen, there are frames like this one without any substep.
    ball.force = [1, 0, 0];
    simulation.setColliders([ball], 0.007);
    const after = await readBuffer(simulation.device, simulation.colliders.buffer);
    const { push, lift, rise } = ColliderLayout.offsets;
    expect(after[push / 4]).toBeGreaterThan(0);
    expect(before[lift / 4]).not.toBe(0);
    expect(after[lift / 4]).toBe(before[lift / 4]);
    expect(after[rise / 4]).toBe(before[rise / 4]);
  });

  it('carries solids over the swell', async () => {
    createSea();
    simulation.setSwells([{ height: 0.2, length: 5, direction: [1, 0] }]);
    // One among the particles, and one far outside the tank.
    const balls = [createBall(0), createBall(30)];
    simulation.setColliders(balls, 0);
    await run(simulation, 2);
    const heights: number[][] = [[], []];
    for (let i = 0; i < 30; i++) {
      await run(simulation, 0.1);
      await syncColliders(simulation);
      balls.forEach((ball, index) => heights[index]!.push(ball.position[1]));
    }
    for (const track of heights) {
      const range = Math.max(...track) - Math.min(...track);
      expect(range).toBeGreaterThan(0.14);
      expect(range).toBeLessThan(0.26);
    }
  });

  it('does not move what flies above the swell', async () => {
    createSea();
    simulation.setSwells([{ height: 0.3, length: 3, direction: [1, 0] }]);
    const ball: Collider = { shape: 'sphere', position: [30, 6, 0], radius: 0.1, density: 500 };
    simulation.setColliders([ball], 0);
    const time = 12 * simulation.config.timeStep;
    const heights: number[] = [];
    for (let i = 0; i < 6; i++) {
      await run(simulation, time);
      await syncColliders(simulation);
      heights.push(ball.position[1]);
    }
    // It falls as if there were no waves.
    for (let i = 2; i < heights.length; i++) {
      const fall = (heights[i]! - 2 * heights[i - 1]! + heights[i - 2]!) / time ** 2;
      expect(fall).toBeGreaterThan(-10.4);
      expect(fall).toBeLessThan(-9.2);
    }
  });

  it('tells how far the swell tilts a solid', async () => {
    createSea();
    simulation.setSwells([{ height: 0.3, length: 8, direction: [1, 0] }]);
    const raft: Collider = {
      shape: 'box',
      position: [30, 0.4, 0],
      size: [0.8, 0.2, 0.8],
      density: 400,
    };
    simulation.setColliders([raft], 0);
    let steepest = 0;
    for (let i = 0; i < 30; i++) {
      await run(simulation, 0.1);
      await syncColliders(simulation);
      steepest = Math.max(steepest, Math.abs(raft.rotation![2]));
    }
    // Half the angle. The waves are 0.12 steep.
    expect(steepest).toBeGreaterThan(0.04);
    expect(steepest).toBeLessThan(0.12);
  });

  it('puts no water into the hulls that it reaches', async () => {
    createSea([-3, 0]);
    const ship: Collider = {
      shape: 'boat',
      model: 'freighter',
      position: [0, 0.4, 0.45],
      size: [1.6, 0.4, 0.5],
      density: 350,
      steady: true,
    };
    const hopper: Collider = {
      shape: 'box',
      hollow: true,
      position: [0, 0.45, -0.45],
      rotation: [0, 0, 0, 1],
      size: [1.6, 0.3, 0.6],
      density: 350,
      steady: true,
    };
    const colliders = [ship, hopper];
    simulation.setColliders(colliders, 0);
    await run(simulation, 1);
    let fastest = 0;
    for (let i = 0; i <= 60; i++) {
      simulation.moveWindow([-3 + i * 0.05, 0]);
      await run(simulation, 0.05);
      if (i % 5 !== 0) continue;
      const { positions, speeds } = await readParticles(simulation);
      fastest = Math.max(fastest, ...speeds.filter((_, n) => positions[n]![1] > 0));
    }
    await syncColliders(simulation);
    const { positions } = await readParticles(simulation);
    const [x, y, z] = hopper.position;
    const onBoard = positions.filter(
      (at) => Math.abs(at[0] - x) < 0.7 && Math.abs(at[2] - z) < 0.2 && at[1] > y - 0.05,
    );
    expect(onBoard.length).toBeLessThan(5);
    expect(fastest).toBeLessThan(1);
    expect(y).toBeCloseTo(0.4 - 0.35 * 0.3 + 0.15, 1);
  });

  it('stays calm around a boat at rest', async () => {
    createSea();
    const ship: Collider = {
      shape: 'boat',
      model: 'freighter',
      position: [0, 0.4, 0],
      size: [1.6, 0.4, 0.5],
    };
    simulation.leaveHulls();
    simulation.setColliders([ship], 0);
    await run(simulation, 2);
    const { positions, speeds } = await readParticles(simulation);
    const moving = speeds.filter((_, n) => positions[n]![1] > 0);
    expect(moving.length).toBeLessThan(speeds.length - 500);
    expect(moving.filter((speed) => speed > 0.3).length).toBeLessThan(50);
  });

  it('pushes less water ahead of a boat with a keel gap', async () => {
    const pushed: number[] = [];
    for (const keelGap of [0, 0.14]) {
      if (pushed.length > 0) simulation.destroy();
      createSea();
      const position = (x: number): [number, number, number] => [x, 0.4, 0];
      const ship = {
        shape: 'boat' as const,
        model: 'freighter' as const,
        position: position(0),
        size: [1.2, 0.4, 0.5] as const,
        steady: true,
        keelGap,
      };
      simulation.leaveHulls();
      for (let i = 0; i <= 45; i++) {
        ship.position = position(i * 0.04);
        simulation.setColliders([ship], 1 / 30);
        simulation.moveWindow([ship.position[0], 0]);
        await run(simulation, 1 / 30);
      }
      const { positions, speeds } = await readParticles(simulation);
      const ahead = speeds.filter((_, n) => {
        const [x, y, z] = positions[n]!;
        const gap = x - ship.position[0] - 0.6;
        return y > 0 && gap > 0 && gap < 0.2 && Math.abs(z) < 0.25;
      });
      pushed.push(mean(ahead));
    }
    expect(pushed[1]).toBeLessThan(0.8 * pushed[0]!);
  });

  it('carries a boat with a keel gap about as high as one without', async () => {
    const heights: number[] = [];
    for (const keelGap of [0, 0.06]) {
      if (heights.length > 0) simulation.destroy();
      createSea();
      const ship: Collider = {
        shape: 'boat',
        model: 'freighter',
        position: [0, 0.45, 0],
        size: [1.6, 0.4, 0.5],
        density: 300,
        keelGap,
      };
      simulation.leaveHulls();
      simulation.setColliders([ship], 0);
      await run(simulation, 3);
      await syncColliders(simulation);
      heights.push(ship.position[1]);
      const [x, , z] = ship.rotation!;
      expect(1 - 2 * (x ** 2 + z ** 2)).toBeGreaterThan(0.98);
    }
    expect(Math.abs(heights[1]! - heights[0]!)).toBeLessThan(0.05);
  });

  it('lets a boat with a keel gap run on ahead, but not sideways', async () => {
    const moved: number[] = [];
    for (const force of [
      [250, 0, 0],
      [0, 0, 250],
    ] as const) {
      if (moved.length > 0) simulation.destroy();
      createSea();
      const ship: Collider = {
        shape: 'boat',
        model: 'freighter',
        position: [0, 0.42, 0],
        size: [1.6, 0.4, 0.5],
        density: 400,
        keelGap: 0.1,
        force,
      };
      simulation.leaveHulls();
      simulation.setColliders([ship], 0);
      await run(simulation, 1.5);
      await syncColliders(simulation);
      moved.push(Math.hypot(ship.position[0], ship.position[2]));
    }
    expect(moved[0]).toBeGreaterThan(1.7 * moved[1]!);
  });

  it('lets a ship longer than the window sail, with its propeller outside', async () => {
    createSea();
    const ship: Collider = {
      shape: 'boat',
      model: 'freighter',
      position: [0, 0.42, 0],
      size: [3.4, 0.4, 0.5],
      density: 400,
      keelGap: 0.1,
      propellers: [{ position: [-1.6, -0.12, 0], radius: 0.08, thrust: 120 }],
    };
    simulation.leaveHulls();
    simulation.setColliders([ship], 0);
    await run(simulation, 1.5);
    await syncColliders(simulation);
    expect(ship.position[0]).toBeGreaterThan(0.15);
  });

  it('is drawn without steps, and never past its particles', () => {
    simulation = createSimulation({
      tank: { width: 8, height: 0.8, depth: 8 },
      cells: 12_000,
      window: { width: 2.4, depth: 2, edge: 0.5 },
      isEndless: true,
      windowStep: 4,
    });
    const { cellSize } = simulation.config;
    let last = simulation.drawnArea.min[0];
    for (let x = 0.01; x < 2; x += 0.01) {
      simulation.moveWindow([x, 0]);
      const { drawnArea, coveredArea } = simulation;
      expect(drawnArea.min[0] - last).toBeCloseTo(0.01, 5);
      expect(drawnArea.min[0]).toBeGreaterThan(coveredArea.min[0] - 1e-6 * cellSize);
      expect(drawnArea.max[0]).toBeLessThan(coveredArea.max[0] + 1e-6 * cellSize);
      last = drawnArea.min[0];
    }
  });

  it('carries a steady ship level and as deep in the window as outside of it', async () => {
    createSea();
    const ships = [0, 2.6].map((x): Collider => ({
      shape: 'boat',
      model: 'freighter',
      position: [x, 0.45, 0],
      size: [1.6, 0.3, 0.4],
      density: 350,
      steady: true,
    }));
    simulation.setColliders(ships, 0);
    await run(simulation, 4);
    await syncColliders(simulation);
    for (const { position, rotation = [0, 0, 0, 1] } of ships) {
      expect(position[1]).toBeGreaterThan(0.35);
      expect(position[1]).toBeLessThan(0.6);
      // How far its up points up.
      expect(1 - 2 * (rotation[0] ** 2 + rotation[2] ** 2)).toBeGreaterThan(0.99);
    }
    expect(ships[0]!.position[1]).toBeCloseTo(ships[1]!.position[1], 1);
  });
});

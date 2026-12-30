import { afterEach, describe, expect, it } from 'vitest';
import { rotateVector, rotationAround } from '../../src/math/quaternion';
import type { Collider } from '../../src/simulation/collider';
import type { FluidSimulation } from '../../src/simulation/fluid-simulation';
import { createSimulation, device, pour, readParticles, run, syncColliders } from './harness';

describe.skipIf(!device)('floating solids', () => {
  let simulation: FluidSimulation;
  afterEach(() => simulation.destroy());

  it.each([
    ['a light box', 300],
    ['a heavy box', 700],
  ])('floats %s as deep as Archimedes says', async (_, density) => {
    simulation = createSimulation();
    pour(simulation, [-0.5, 0, -0.25], [0.5, 0.5, 0.25]);
    const height = 0.2;
    const box: Collider = {
      shape: 'box',
      position: [0, 0.5, 0],
      size: [0.3, height, 0.3],
      density,
    };
    simulation.setColliders([box], 0);
    await run(simulation, 5);
    await syncColliders(simulation);
    const { positions } = await readParticles(simulation);

    // Water level from the particles away from the box.
    const open = positions.filter(([x]) => Math.abs(x) > 0.25).map((p) => p[1]);
    const surface = open.toSorted((a, b) => a - b)[Math.floor(open.length * 0.99)]!;
    const submerged = (surface - (box.position[1] - height / 2)) / height;
    expect(submerged).toBeGreaterThan(density / 1000 - 0.15);
    expect(submerged).toBeLessThan(density / 1000 + 0.15);
    // Still upright.
    expect(Math.abs(box.rotation![3])).toBeGreaterThan(0.98);
  });

  it('feels low weight lag behind when pushed, and not at all in free fall', async () => {
    simulation = createSimulation();
    pour(simulation, [-0.5, 0, -0.25], [-0.45, 0.05, -0.2]);
    const box = (force?: [number, number, number]): Collider => ({
      shape: 'box',
      position: [0, 0.6, 0],
      size: [0.2, 0.1, 0.1],
      density: 500,
      ballast: [0, -0.04, 0],
      rotation: rotationAround([0, 0, 1], 20),
      force,
    });
    const nose = async (solid: Collider) => {
      simulation.setColliders([solid], 0);
      await run(simulation, 0.15);
      await syncColliders(simulation);
      return rotateVector(solid.rotation!, [1, 0, 0])[1];
    };
    const tilt = Math.sin((20 * Math.PI) / 180);
    expect(await nose(box())).toBeCloseTo(tilt, 1);
    // Pushed forward in the middle, the weight below stays behind and the nose goes down. 1 kg, so 10 m/s².
    expect(await nose(box([10, 0, 0]))).toBeLessThan(tilt - 0.1);
  });

  it('turns a tipped boat upright again', async () => {
    simulation = createSimulation();
    pour(simulation, [-0.5, 0, -0.25], [0.5, 0.4, 0.25]);
    const boat: Collider = {
      shape: 'boat',
      position: [0, 0.5, 0],
      size: [0.6, 0.28, 0.26],
      density: 420,
      rotation: rotationAround([1, 0, 0], 60),
    };
    simulation.setColliders([boat], 0);
    await run(simulation, 5);
    await syncColliders(simulation);
    // Height of the boat's own up axis: 1 is upright, 0 is on its side.
    const [x, , z] = boat.rotation!;
    expect(1 - 2 * (x * x + z * z)).toBeGreaterThan(0.95);
    expect(boat.position[1]).toBeGreaterThan(0.3);
  });

  it.each([
    ['dinghy', 400],
    ['workboat', 420],
    ['freighter', 240],
    ['catamaran', 300],
  ] as const)('floats a %s level', async (model, density) => {
    simulation = createSimulation({ tank: { width: 1.4, height: 0.6, depth: 0.8 }, cells: 60_000 });
    pour(simulation, simulation.config.tankOrigin, [0.7, 0.3, 0.4]);
    const boat: Collider = {
      shape: 'boat',
      model,
      position: [0, 0.34, 0],
      size: [0.8, 0.33, 0.31],
      density,
    };
    simulation.setColliders([boat], 0);
    await run(simulation, 5);
    await syncColliders(simulation);
    const bowRise = rotateVector(boat.rotation!, [1, 0, 0])[1];
    const pitch = (Math.asin(bowRise) * 180) / Math.PI;
    expect(Math.abs(pitch), `pitch is ${pitch.toFixed(2)} degrees`).toBeLessThan(2);
  });

  it('raises the bow of a boat with its ballast further aft', async () => {
    const pitches: number[] = [];
    for (const aft of [0.08, 0.14]) {
      simulation = createSimulation({
        tank: { width: 1.4, height: 0.6, depth: 0.8 },
        cells: 30_000,
      });
      pour(simulation, simulation.config.tankOrigin, [0.7, 0.3, 0.4]);
      const boat: Collider = {
        shape: 'boat',
        position: [0, 0.34, 0],
        size: [0.8, 0.33, 0.31],
        density: 420,
        ballast: [-aft, -0.11, 0],
      };
      simulation.setColliders([boat], 0);
      await run(simulation, 4);
      await syncColliders(simulation);
      pitches.push(rotateVector(boat.rotation!, [1, 0, 0])[1]);
    }
    expect(pitches[1]! - pitches[0]!).toBeGreaterThan(0.03);
  });

  it('keeps a boat flat while it turns hard', async () => {
    simulation = createSimulation({ tank: { width: 1.6, height: 0.7, depth: 1.6 }, cells: 24_000 });
    pour(simulation, simulation.config.tankOrigin, [0.8, 0.35, 0.8]);
    const boat: Collider = {
      shape: 'boat',
      position: [0, 0.4, 0],
      size: [0.8, 0.33, 0.31],
      density: 420,
      torque: [0, 20, 0],
    };
    simulation.setColliders([boat], 0);
    let lowest = 1;
    for (let second = 0; second < 6; second++) {
      await run(simulation, 1);
      await syncColliders(simulation);
      lowest = Math.min(lowest, rotateVector(boat.rotation!, [0, 1, 0])[1]);
    }
    expect(lowest).toBeGreaterThan(0.9);
  });

  it('lifts the stern of a boat that hits the floor', async () => {
    simulation = createSimulation({ gravity: [0, 0, 0] });
    // Far from the only water, so just the floor can turn the boat.
    pour(simulation, [-0.5, 0, -0.25], [-0.45, 0.05, -0.2]);
    const boat: Collider = {
      shape: 'boat',
      position: [0.1, 0.35, 0],
      size: [0.6, 0.28, 0.26],
      density: 420,
      rotation: rotationAround([0, 0, 1], 40),
    };
    const bowRise = () => rotateVector(boat.rotation!, [1, 0, 0])[1];
    const before = bowRise();
    boat.force = [0, -20, 0];
    simulation.setColliders([boat], 0);
    await run(simulation, 0.5);
    await syncColliders(simulation);
    expect(bowRise()).toBeLessThan(before - 0.2);
  });

  it('pushes a solid with the given force', async () => {
    simulation = createSimulation({ gravity: [0, 0, 0] });
    // Far from the only water, so nothing slows it down.
    pour(simulation, [-0.5, 0, -0.25], [-0.45, 0.05, -0.2]);
    const ball: Collider = {
      shape: 'sphere',
      position: [-0.2, 0.5, 0],
      radius: 0.1,
      density: 500,
    };
    const mass = 500 * (4 / 3) * Math.PI * 0.1 ** 3;
    ball.force = [mass, 0, 0];
    simulation.setColliders([ball], 0);
    await run(simulation, 0.5);
    await syncColliders(simulation);
    // 1 m/s² for half a second.
    expect(ball.position[0]).toBeCloseTo(-0.2 + 0.125, 2);
  });

  it('sinks a dense ball', async () => {
    simulation = createSimulation();
    pour(simulation, [-0.5, 0, -0.25], [0.5, 0.4, 0.25]);
    const ball: Collider = {
      shape: 'sphere',
      position: [0, 0.4, 0],
      radius: 0.1,
      density: 3000,
    };
    simulation.setColliders([ball], 0);
    await run(simulation, 2);
    await syncColliders(simulation);
    expect(ball.position[1]).toBeCloseTo(0.1, 1);
  });

  it('reports where a solid floats while another one is moved', async () => {
    simulation = createSimulation({ gravity: [0, 0, 0] });
    pour(simulation, [-0.5, 0, -0.25], [-0.45, 0.05, -0.2]);
    const mass = 500 * (4 / 3) * Math.PI * 0.1 ** 3;
    const ball: Collider = {
      shape: 'sphere',
      position: [-0.2, 0.5, 0],
      radius: 0.1,
      density: 500,
      force: [mass, 0, 0],
    };
    const wall: Collider = { shape: 'box', position: [0.4, 0.1, 0], size: [0.05, 0.1, 0.1] };
    simulation.setColliders([ball, wall], 0);
    await run(simulation, 0.5);
    const isRead = syncColliders(simulation);
    wall.position = [0.4, 0.12, 0];
    simulation.setColliders([ball, wall], 0.01);
    await isRead;
    expect(ball.position[0]).toBeCloseTo(-0.2 + 0.125, 2);
  });

  it('keeps the speed of a solid that is let go while it is moved', async () => {
    simulation = createSimulation({ gravity: [0, 0, 0] });
    pour(simulation, [-0.5, 0, -0.25], [-0.45, 0.05, -0.2]);
    const at = (frame: number) => [-0.4 + frame * 0.005, 0.5, 0] as const;
    const ball: Collider = { shape: 'sphere', position: at(0), radius: 0.1 };
    simulation.setColliders([ball], 0);
    for (let frame = 1; frame <= 5; frame++) {
      ball.position = at(frame);
      simulation.setColliders([ball], 0.01);
      await run(simulation, 0.01);
    }
    ball.density = 500;
    ball.position = [...ball.position];
    simulation.setColliders([ball], 0.01);
    await run(simulation, 0.3);
    await syncColliders(simulation);
    expect(ball.position[0]).toBeCloseTo(at(5)[0] + 0.15, 2);
  });
});

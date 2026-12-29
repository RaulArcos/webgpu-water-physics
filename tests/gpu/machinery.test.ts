import { afterEach, describe, expect, it } from 'vitest';
import { rotateVector } from '../../src/math/quaternion';
import type { BoatCollider, Fin, Propeller } from '../../src/simulation/collider';
import type { FluidSimulation } from '../../src/simulation/fluid-simulation';
import { createSimulation, device, mean, pour, readParticles, run, syncColliders } from './harness';

describe.skipIf(!device)('boat machinery', () => {
  let simulation: FluidSimulation;
  afterEach(() => simulation.destroy());

  const WATER_DEPTH = 0.4;
  const createPropeller = (): Propeller => ({
    position: [-0.75, -0.2, 0],
    radius: 0.15,
    thrust: 90,
  });
  const createRudder = (angle: number): Fin => ({
    position: [-0.95, -0.2, 0],
    normal: [-Math.sin(angle), 0, Math.cos(angle)],
    area: 0.08,
  });

  /** A boat in a long tank, with its bow to the right. */
  async function sail(
    machines: Pick<BoatCollider, 'propellers' | 'fins'>,
    { depth = WATER_DEPTH, seconds = 2.5 } = {},
  ): Promise<BoatCollider> {
    simulation = createSimulation({ tank: { width: 5, height: 1, depth: 2.4 }, cells: 30_000 });
    pour(simulation, simulation.config.tankOrigin, [2.5, depth, 1.2]);
    const boat: BoatCollider = {
      shape: 'boat',
      position: [-1, 0.45, 0],
      size: [1.1, 0.5, 0.5],
      density: 400,
      ...machines,
    };
    simulation.setColliders([boat], 0);
    await run(simulation, seconds);
    await syncColliders(simulation);
    return boat;
  }

  const bowOf = (boat: BoatCollider) => rotateVector(boat.rotation!, [1, 0, 0]);

  it('pushes the boat forward and the water behind it back', async () => {
    const boat = await sail({ propellers: [createPropeller()] }, { seconds: 1.5 });
    expect(boat.position[0]).toBeGreaterThan(-0.8);
    expect(Math.abs(bowOf(boat)[2])).toBeLessThan(0.15);

    const { positions, velocities } = await readParticles(simulation);
    const behind = velocities.filter((_, i) => {
      // Where the propeller is and a bit further.
      const [x, y, z] = positions[i]!;
      return (
        Math.abs(x - boat.position[0] + 0.85) < 0.1 && Math.abs(y - 0.25) < 0.1 && Math.abs(z) < 0.1
      );
    });
    // The boat alone would drag it along.
    expect(mean(behind.map(([x]) => x))).toBeLessThan(-0.05);
  });

  it('does nothing in the air', async () => {
    const above: Propeller = { ...createPropeller(), position: [-0.75, 0.6, 0] };
    const boat = await sail({ propellers: [above] });
    expect(Math.abs(boat.position[0] + 1)).toBeLessThan(0.05);
  });

  it.each([
    ['left', 0.6, -1],
    ['right', -0.6, 1],
  ])('turns %s with the rudder', async (_, angle, side) => {
    const boat = await sail({ propellers: [createPropeller()], fins: [createRudder(angle)] });
    expect(bowOf(boat)[2] * side).toBeGreaterThan(0.2);
    // Without falling over.
    expect(rotateVector(boat.rotation!, [0, 1, 0])[1]).toBeGreaterThan(0.95);
  });

  it('cannot turn without water flowing past the rudder', async () => {
    const boat = await sail({ fins: [createRudder(0.6)] });
    simulation.destroy();
    // Both drift a little while the water finds its place around the hull.
    const drifting = await sail({});
    expect(Math.abs(bowOf(boat)[2] - bowOf(drifting)[2])).toBeLessThan(0.04);
  });
});

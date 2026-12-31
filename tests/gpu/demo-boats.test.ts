import { afterEach, describe, expect, it } from 'vitest';
import { BOATS, createBoat } from '../../demos/boat/boats';
import { installMachinery } from '../../demos/boat/machinery';
import { rotateVector } from '../../src/math/quaternion';
import { add, length, subtract } from '../../src/math/vec3';
import type { FluidSimulation } from '../../src/simulation/fluid-simulation';
import { createSimulation, device, mean, pour, readParticles, run, syncColliders } from './harness';

describe.skipIf(!device)('boats of the demos', () => {
  let simulation: FluidSimulation;
  afterEach(() => simulation.destroy());

  const WATER_DEPTH = 0.6;
  const FULL_POWER = 1.9;
  /** Metres around a propeller where it takes its water from. */
  const REACH = 0.2;

  /** Water around the propeller, relative to how much fits there. */
  async function waterAt(position: readonly [number, number, number]): Promise<number> {
    const { positions } = await readParticles(simulation);
    const near = positions.filter((particle) => length(subtract(particle, position)) < REACH);
    const volume = near.length * simulation.config.particleSpacing ** 3;
    // Part of the sphere can be below the floor.
    const cap = Math.max(REACH - position[1], 0);
    const room = (4 / 3) * Math.PI * REACH ** 3 - (Math.PI * cap ** 2 * (3 * REACH - cap)) / 3;
    return volume / room;
  }

  // At speed there is a hollow behind the hull. A propeller in there draws air and loses its grip.
  it.each(['dinghy', 'workboat', 'freighter'])('%s keeps its propeller in water', async (name) => {
    const type = BOATS[name]!;
    simulation = createSimulation({ tank: { width: 13, height: 1.2, depth: 2.6 }, cells: 16_000 });
    pour(simulation, simulation.config.tankOrigin, [6.5, WATER_DEPTH, 1.3]);
    const boat = createBoat(type, [-4.6, WATER_DEPTH, 0]);
    installMachinery(boat, type).set(FULL_POWER, 0);
    simulation.setColliders([boat], 0);

    await run(simulation, 1.5);
    const amounts: number[] = [];
    for (let i = 0; i < 4; i++) {
      await run(simulation, 0.4);
      await syncColliders(simulation);
      const arm = rotateVector(boat.rotation!, boat.propellers![0]!.position);
      amounts.push(await waterAt(add(boat.position, arm)));
    }
    // The hull takes some of the space.
    expect(mean(amounts)).toBeGreaterThan(0.67);
    // Without its bow in the air.
    expect(rotateVector(boat.rotation!, [1, 0, 0])[1]).toBeLessThan(0.3);
  });
});

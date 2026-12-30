import { afterEach, describe, expect, it } from 'vitest';
import type { Collider } from '../../src/simulation/collider';
import type { FluidSimulation } from '../../src/simulation/fluid-simulation';
import { createSimulation, device, pour, readBuffer, run } from './harness';

const DETAIL = 4;
/** Half floats. */
const TEXEL_WORDS = 4;

describe.skipIf(!device)('ripples', () => {
  let simulation: FluidSimulation;
  afterEach(() => simulation.destroy());

  function fillPool(): void {
    simulation = createSimulation(
      { tank: { width: 3, height: 0.8, depth: 1.5 }, cells: 30_000 },
      { rippleDetail: DETAIL },
    );
    pour(simulation, simulation.config.tankOrigin, [1.5, 0.35, 0.75]);
  }

  /** Average height without its sign, in cells, over the left and the right half of the pool. */
  async function heights(): Promise<[left: number, right: number]> {
    const texture = simulation.ripples!.textures[simulation.ripples!.current];
    const { width, height } = texture;
    const bytesPerRow = Math.ceil((width * TEXEL_WORDS * 2) / 256) * 256;
    const buffer = device!.createBuffer({
      size: bytesPerRow * height,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
    });
    const encoder = device!.createCommandEncoder();
    encoder.copyTextureToBuffer({ texture }, { buffer, bytesPerRow }, [width, height]);
    device!.queue.submit([encoder.finish()]);
    const data = new Float16Array((await readBuffer(device!, buffer)).buffer);
    const sums: [number, number] = [0, 0];
    for (let z = 0; z < height; z++) {
      for (let x = 0; x < width; x++) {
        const value = data[(z * bytesPerRow) / 2 + x * TEXEL_WORDS]!;
        expect(Number.isFinite(value)).toBe(true);
        sums[x < width / 2 ? 0 : 1] += Math.abs(value) / ((width * height) / 2);
      }
    }
    return sums;
  }

  it('leave still water flat, and start around a hull that moves', async () => {
    fillPool();
    await run(simulation, 3);
    const calm = await heights();
    const ball: Collider = { shape: 'sphere', position: [-1.1, 0.35, 0], radius: 0.12 };
    for (let frame = 0; frame < 40; frame++) {
      ball.position = [-1.1 + frame * 0.012, 0.35, 0];
      simulation.setColliders([ball], 1 / 60);
      await run(simulation, 1 / 60);
    }
    const [left, right] = await heights();
    expect(left).toBeGreaterThan(5 * calm[0]);
    expect(left).toBeGreaterThan(2 * right);
  });

  it('start where drops fall in', async () => {
    fillPool();
    await run(simulation, 3);
    const calm = await heights();
    const [x, , z] = simulation.config.tankOrigin;
    for (let i = 0; i < 6; i++) {
      pour(simulation, [x + 0.5, 0.65, z + 0.7], [x + 0.56, 0.71, z + 0.76]);
      await run(simulation, 0.1);
    }
    await run(simulation, 0.15);
    const [left, right] = await heights();
    expect(left).toBeGreaterThan(3 * calm[0]);
    expect(left).toBeGreaterThan(2 * right);
  });

  it('fade once nothing starts them', async () => {
    fillPool();
    const ball: Collider = { shape: 'sphere', position: [0, 0.35, 0], radius: 0.15 };
    for (let frame = 0; frame < 30; frame++) {
      ball.position = [frame * 0.015, 0.35, 0];
      simulation.setColliders([ball], 1 / 60);
      await run(simulation, 1 / 60);
    }
    const [, wild] = await heights();
    simulation.setColliders([], 1 / 60);
    await run(simulation, 8);
    const [, calm] = await heights();
    expect(calm).toBeLessThan(0.3 * wild);
  });
});

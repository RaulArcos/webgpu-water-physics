import { beforeAll, describe, expect, it } from 'vitest';
import { buildOnGpu } from '../../src/gpu/device';
import { resolveAppearance } from '../../src/rendering/appearance';
import { OrbitCamera } from '../../src/rendering/orbit-camera';
import { WaterRenderer, type RenderPerformance } from '../../src/rendering/water-renderer';
import type { SimulationOptions } from '../../src/simulation/config';
import type { SolverOptions } from '../../src/simulation/fluid-simulation';
import { createSimulation, device, pour, readBuffer } from './harness';

const SIZE = 128;
const FULL: RenderPerformance = { surfaceScale: 1, causticsInterval: 1 };

interface Setup {
  config?: Partial<SimulationOptions>;
  solver?: SolverOptions;
  render?: Partial<RenderPerformance>;
  skipHidden?: boolean;
}

/** The middle of the image after a few frames, as [red, green, blue]. */
async function drawPool({ config, solver, render, skipHidden = false }: Setup): Promise<number[]> {
  const output = device!.createTexture({
    size: [SIZE, SIZE],
    format: 'rgba8unorm',
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
  });
  const context = { getCurrentTexture: () => output } as unknown as GPUCanvasContext;
  const simulation = createSimulation({ cells: 10_000, ...config }, solver);
  const { tank, tankOrigin } = simulation.config;
  const appearance = resolveAppearance({ background: '#fff' }, tank.height);
  const { min, max } = simulation.coveredArea;
  pour(simulation, min, [max[0], 0.4, max[2]]);
  simulation.findsSurface = skipHidden;

  // Rejects if any of the shaders or commands are invalid.
  const pixels = await buildOnGpu(device!, () => {
    const performance = { ...FULL, ...render };
    const renderer = new WaterRenderer(context, 'rgba8unorm', simulation, appearance, performance);
    const corner = [tank.width / 2, tank.height, tank.depth / 2] as const;
    const camera = new OrbitCamera(tankOrigin, corner, { elevation: 40 });
    simulation.setColliders([{ shape: 'boat', position: [0, 0.4, 0], size: [0.3, 0.1, 0.1] }], 0);
    const pixels = device!.createBuffer({
      size: SIZE * SIZE * 4,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
    });
    for (let i = 0; i < 4; i++) {
      const encoder = device!.createCommandEncoder();
      // Also draws once before there was a step.
      if (i > 0) simulation.step(encoder, 3);
      renderer.render(encoder, camera.frame(1), 0.5);
      encoder.copyTextureToBuffer({ texture: output }, { buffer: pixels, bytesPerRow: SIZE * 4 }, [
        SIZE,
        SIZE,
      ]);
      device!.queue.submit([encoder.finish()]);
    }
    return pixels;
  });
  const data = new Uint8Array((await readBuffer(device!, pixels)).buffer);
  simulation.destroy();
  // A patch of open water between the boat and the front wall.
  const sum = [0, 0, 0];
  for (let y = 74; y < 82; y++) {
    for (let x = 60; x < 68; x++) {
      for (let c = 0; c < 3; c++) sum[c]! += data[(y * SIZE + x) * 4 + c]! / 64;
    }
  }
  return sum;
}

describe.skipIf(!device)('WaterRenderer', () => {
  let expected: number[];
  beforeAll(async () => {
    expected = await drawPool({});
  });

  it.each<[string, Setup]>([
    ['hidden particles left out', { skipHidden: true }],
    ['compact particles', { solver: { compactParticles: true } }],
    ['the water at half resolution', { render: { surfaceScale: 0.5 } }],
    ['fewer light patterns', { render: { causticsInterval: 3 } }],
    ['all foam slots', { solver: { liveFoamOnly: false } }],
  ])('draws the same water with %s', async (_, setup) => {
    const actual = await drawPool(setup);
    // Water, and not the white background.
    expect(expected[0]).toBeLessThan(200);
    actual.forEach((value, i) => expect(Math.abs(value - expected[i]!)).toBeLessThan(6));
  });

  it('draws a sea that looks like the particles', async () => {
    const tank = { width: 4, height: 1, depth: 4 };
    const full = await drawPool({ config: { tank, cells: 60_000 } });
    const window = { width: 1, depth: 1, edge: 0.3 };
    const sea = await drawPool({ config: { tank, window, cells: 3750 } });
    sea.forEach((value, i) => expect(Math.abs(value - full[i]!)).toBeLessThan(12));
  });
});

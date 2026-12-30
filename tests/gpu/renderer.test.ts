import { beforeAll, describe, expect, it } from 'vitest';
import { buildOnGpu } from '../../src/gpu/device';
import { resolveAppearance, type AppearanceOptions } from '../../src/rendering/appearance';
import { OrbitCamera } from '../../src/rendering/orbit-camera';
import { WaterRenderer, type RenderPerformance } from '../../src/rendering/water-renderer';
import type { Collider } from '../../src/simulation/collider';
import type { SimulationOptions } from '../../src/simulation/config';
import type { SolverOptions } from '../../src/simulation/fluid-simulation';
import { createSimulation, device, pour, readBuffer } from './harness';

const SIZE = 128;
const FULL: RenderPerformance = {
  surfaceScale: 1,
  causticsInterval: 1,
  reflections: true,
  largestDrop: 12,
};

interface Setup {
  config?: Partial<SimulationOptions>;
  solver?: SolverOptions;
  render?: Partial<RenderPerformance>;
  skipHidden?: boolean;
  boat?: Collider;
  appearance?: AppearanceOptions;
}

const BOAT: Collider = { shape: 'boat', position: [0, 0.4, 0], size: [0.3, 0.1, 0.1] };

/** The pixels after a few frames, as red, green, blue and alpha. */
async function drawImage({
  config,
  solver,
  render,
  skipHidden = false,
  boat = BOAT,
  appearance: look,
}: Setup): Promise<Uint8Array> {
  const output = device!.createTexture({
    size: [SIZE, SIZE],
    format: 'rgba8unorm',
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
  });
  const context = { getCurrentTexture: () => output } as unknown as GPUCanvasContext;
  const simulation = createSimulation({ cells: 10_000, ...config }, solver);
  const { tank, tankOrigin } = simulation.config;
  const appearance = resolveAppearance({ background: '#fff', ...look }, tank.height);
  const { min, max } = simulation.coveredArea;
  pour(simulation, min, [max[0], 0.4, max[2]]);
  simulation.findsSurface = skipHidden;

  // Rejects if any of the shaders or commands are invalid.
  const pixels = await buildOnGpu(device!, () => {
    const performance = { ...FULL, ...render };
    const renderer = new WaterRenderer(context, 'rgba8unorm', simulation, appearance, performance);
    const corner = [tank.width / 2, tank.height, tank.depth / 2] as const;
    const camera = new OrbitCamera(tankOrigin, corner, { elevation: 40 });
    simulation.setColliders([boat], 0);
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
  return data;
}

/** The middle of the image as [red, green, blue]. */
async function drawPool(setup: Setup): Promise<number[]> {
  const data = await drawImage(setup);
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
    ['ripples on still water', { solver: { rippleDetail: 4 } }],
    ['all foam slots', { solver: { liveFoamOnly: false } }],
  ])('draws the same water with %s', async (_, setup) => {
    const actual = await drawPool(setup);
    // Water, and not the white background.
    expect(expected[0]).toBeLessThan(200);
    actual.forEach((value, i) => expect(Math.abs(value - expected[i]!)).toBeLessThan(6));
  });

  it('draws still water down to a deeper floor', async () => {
    // Wide enough to look down at the floor, and not out through the back.
    const config = { tank: { width: 2, height: 1, depth: 2 }, cells: 30_000 };
    const shallow = await drawPool({ config });
    const deep = await drawPool({ config, appearance: { floorDepth: 0.4 } });
    // Red is what water takes away first.
    expect(deep[0]).toBeLessThan(shallow[0]! - 10);
    expect(deep[2]).toBeGreaterThan(deep[0]!);
  });

  it('mirrors what stands above the water', async () => {
    // A red wall across the back of the pool, seen from the front.
    const boat: Collider = {
      shape: 'box',
      position: [0, 0.75, -0.2],
      size: [1, 0.6, 0.05],
      color: '#f00',
    };
    const sky = await drawPool({ boat, render: { reflections: false } });
    const mirrored = await drawPool({ boat });
    // Seen from this high up, water mirrors about 2% of what is above it. The wall has as much red as the
    // white background that it hides, but no green or blue.
    expect(Math.abs(mirrored[0]! - sky[0]!)).toBeLessThan(1);
    expect(sky[1]! - mirrored[1]!).toBeGreaterThan(2);
    expect(sky[2]! - mirrored[2]!).toBeGreaterThan(2);
  });

  it('draws the propeller and rudder of a boat', async () => {
    const boat: Collider = { ...BOAT, position: [0, 0.7, 0], density: 400 };
    const bare = await drawImage({ boat });
    const equipped = await drawImage({
      boat: {
        ...boat,
        propellers: [{ position: [-0.25, 0, 0], radius: 0.06, thrust: 0 }],
        fins: [{ position: [0.3, 0, 0], normal: [0, 0, 1], area: 0.01 }],
      },
    });
    // One is behind the boat and the other in front of it.
    const changed = [0, 0];
    for (let i = 0; i < bare.length; i += 4) {
      if (Math.abs(bare[i]! - equipped[i]!) < 30) continue;
      changed[(i / 4) % SIZE < SIZE / 2 ? 0 : 1]!++;
    }
    expect(Math.min(...changed)).toBeGreaterThan(10);
  });

  it('draws a sea that looks like the particles', async () => {
    const tank = { width: 4, height: 1, depth: 4 };
    const full = await drawPool({ config: { tank, cells: 60_000 } });
    const window = { width: 1, depth: 1, edge: 0.3 };
    const sea = await drawPool({ config: { tank, window, cells: 3750 } });
    sea.forEach((value, i) => expect(Math.abs(value - full[i]!)).toBeLessThan(12));
  });
});

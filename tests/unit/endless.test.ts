import { describe, expect, it } from 'vitest';
import { OrbitCamera } from '../../src/rendering/orbit-camera';
import { createSimulationConfig } from '../../src/simulation/config';
import { wrapOffset } from '../../src/simulation/drift';
import { SwellLayout } from '../../src/simulation/layouts';
import { packSwells, type SwellMoment } from '../../src/simulation/swell';
import { placeWindow } from '../../src/simulation/window';

const config = createSimulationConfig({
  tank: { width: 8, height: 0.8, depth: 8 },
  cells: 12_000,
  gravity: [0, -9.81, 0],
  viscosity: 1e-6,
  maxFill: 0.6,
  window: { width: 2.4, depth: 2, edge: 0.5 },
  isEndless: true,
});

describe('the tank of an endless sea', () => {
  it('makes the cells larger when the GPU could not handle the window', () => {
    const { gridSize, cellSize } = createSimulationConfig({
      tank: { width: 130, height: 7.5, depth: 110 },
      cells: 4_500_000,
      gravity: [0, -9.81, 0],
      viscosity: 0,
      maxFill: 0.5,
      window: { width: 64, depth: 64, edge: 4.4 },
      isEndless: true,
      windowStep: 4,
    });
    const blocks = gridSize.reduce((product, cells) => product * Math.ceil(cells / 4), 1);
    expect(blocks).toBeLessThanOrEqual(65_535);
    expect(gridSize[0] * cellSize).toBeCloseTo(64, -1);
  });

  it('has open water on every side of the window', () => {
    expect(placeWindow(config, [-100, 100]).openSides).toEqual([1, 1, 1, 1]);
  });

  it('grows when it has too little room for the window to move', () => {
    const { worldSize, gridSize } = createSimulationConfig({
      tank: { width: 1, height: 0.8, depth: 1 },
      cells: 12_000,
      gravity: [0, -9.81, 0],
      viscosity: 1e-6,
      maxFill: 0.6,
      window: { width: 1, depth: 1, edge: 0.2 },
      isEndless: true,
    });
    expect(worldSize[0]).toBeGreaterThan(gridSize[0] + 60);
  });
});

describe('wrapOffset', () => {
  it('stays inside the storage in both directions', () => {
    expect(wrapOffset([-5, 23], [10, 4, 7])).toEqual([5, 2]);
  });
});

describe('packSwells', () => {
  const moment: SwellMoment = { time: 0, corner: [0, 0, 0], depth: 0.4, gravity: 9.81 };
  const phaseAt = (change: Partial<SwellMoment>, length = 5) => {
    const swells = [{ height: 0.2, length, direction: [3, 0] as const }];
    const data = new Float32Array(packSwells(swells, config, { ...moment, ...change }));
    return data[SwellLayout.offsets.phase / 4]!;
  };

  it('keeps waves in place when the tank moves, however far', () => {
    // A whole number of waves further, nothing looks different.
    expect(Math.cos(phaseAt({ corner: [5_000_000, 0, 0] }))).toBeCloseTo(1, 6);
    expect(phaseAt({ corner: [1.25, 0, 0] })).toBeCloseTo(Math.PI / 2, 4);
  });

  it('moves long waves faster', () => {
    const speed = (length: number) => (-phaseAt({ time: 0.1 }, length) * length) / (2 * Math.PI);
    expect(speed(8)).toBeGreaterThan(speed(1));
  });

  it('leaves out waves without a height', () => {
    const none = [{ height: 0, length: 5, direction: [1, 0] as const }];
    expect(new Float32Array(packSwells(none, config, moment)).every((v) => v === 0)).toBe(true);
  });
});

describe('OrbitCamera', () => {
  it('gives the same view from another origin', () => {
    const near = new OrbitCamera([-1, 0, -1], [1, 1, 1], {}, { viewDistance: 50 });
    const far = new OrbitCamera([-1, 0, -1], [1, 1, 1], {}, { viewDistance: 50 });
    far.target = [1e6, 0.5, -1e6];
    const moved = far.frame(1.5, [1e6, 0, -1e6]);
    const expected = near.frame(1.5);
    moved.view.forEach((value, i) => expect(value).toBeCloseTo(expected.view[i]!, 4));
    expect(moved.projection).toEqual(expected.projection);
  });
});

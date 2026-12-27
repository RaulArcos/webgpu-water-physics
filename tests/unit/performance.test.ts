import { describe, expect, it } from 'vitest';
import { WaterError } from '../../src/errors';
import { overridePerformance, resolvePerformance } from '../../src/performance';
import { ResolutionGovernor } from '../../src/rendering/resolution-governor';
import { createSimulationConfig, squashedDepth } from '../../src/simulation/config';
import { placeWindow } from '../../src/simulation/window';

describe('resolvePerformance', () => {
  it('fills in the preset around the given options', () => {
    const speed = resolvePerformance('speed');
    const mixed = resolvePerformance({ preset: 'speed', surfaceScale: 1 });
    expect(mixed).toEqual({ ...speed, surfaceScale: 1 });
  });

  it('ignores options that are undefined', () => {
    expect(resolvePerformance({ stepSize: undefined })).toEqual(resolvePerformance());
  });

  it.each([
    { stepSize: 0.9 },
    { surfaceScale: 0 },
    { causticsInterval: 0 },
    { maxFoam: 0 },
    { maxWaterDepth: -1 },
    { targetFps: NaN },
  ])('rejects %o', (options) => {
    expect(() => overridePerformance(resolvePerformance(), options)).toThrow(WaterError);
  });

  it('rejects an unknown preset', () => {
    expect(() => resolvePerformance('turbo' as 'speed')).toThrow(WaterError);
  });
});

describe('ResolutionGovernor', () => {
  /** Runs against a made-up GPU, where `frameTime` depends on the scale. */
  function simulate(frameTime: (scale: number) => number, seconds: number, targetFps = 60) {
    const governor = new ResolutionGovernor();
    for (let time = 0; time < seconds;) {
      const elapsed = frameTime(governor.scale);
      governor.update(elapsed, targetFps, 0.4);
      time += elapsed;
    }
    return governor.scale;
  }

  it('keeps the full resolution when that is fast enough', () => {
    expect(simulate(() => 1 / 60, 20)).toBe(1);
  });

  it('lowers it until the target is reached', () => {
    // 30 fps at full resolution, all of it from pixels.
    const scale = simulate((s) => Math.max(s * s * (1 / 30), 1 / 60), 6);
    expect(scale).toBeLessThan(0.75);
    expect(scale).toBeGreaterThan(0.5);
  });

  it('does not blur the image when pixels are not the problem', () => {
    expect(simulate(() => 1 / 20, 6)).toBe(1);
  });

  it('goes back to full resolution when it is turned off', () => {
    const governor = new ResolutionGovernor();
    governor.scale = 0.64;
    expect(governor.update(1 / 60, 0, 0.4)).toBe(true);
    expect(governor.scale).toBe(1);
  });
});

describe('a window in a larger tank', () => {
  const options = {
    tank: { width: 20, height: 1, depth: 10 },
    cells: 25_000,
    gravity: [0, -9.81, 0],
    viscosity: 1e-6,
    maxFill: 0.6,
  } as const;
  const config = createSimulationConfig({ ...options, window: { width: 5, depth: 4, edge: 1 } });

  it('spends all cells on the window', () => {
    const [x, y, z] = config.gridSize;
    expect(x * y * z).toBeGreaterThan(22_000);
    expect(x * config.cellSize).toBeCloseTo(5, 0);
    expect(config.worldSize[0] * config.cellSize).toBeCloseTo(20, 0);
  });

  it('has sea on all sides in the middle, and walls where it touches the tank', () => {
    expect(placeWindow(config, [0, 0]).openSides).toEqual([1, 1, 1, 1]);
    expect(placeWindow(config, [100, 0]).openSides).toEqual([1, 1, 0, 1]);
    expect(placeWindow(config, [-100, -100]).openSides).toEqual([0, 0, 1, 1]);
  });

  it('stays inside the tank', () => {
    const { origin } = placeWindow(config, [100, -100]);
    expect(origin[0]).toBe(config.worldSize[0] - config.gridSize[0]);
    expect(origin[2]).toBe(0);
  });

  it('knows how much water is squashed by its own weight', () => {
    expect(squashedDepth(config, 5, 0)).toBe(5);
    const weight = 9.81 * (config.timeStep ** 2 / config.cellSize);
    const squashed = squashedDepth(config, 5, weight);
    expect(squashed).toBeLessThan(5);
    expect(squashed).toBeGreaterThan(4.5);
  });
});

describe('steps sized for shallow water', () => {
  it('are longer', () => {
    const options = {
      tank: { width: 2, height: 1, depth: 1 },
      cells: 20_000,
      gravity: [0, -9.81, 0],
      viscosity: 1e-6,
      maxFill: 0.6,
    } as const;
    const deep = createSimulationConfig(options);
    const shallow = createSimulationConfig({ ...options, maxWaterDepth: 0.25 });
    expect(shallow.timeStep / deep.timeStep).toBeCloseTo(2, 1);
  });
});

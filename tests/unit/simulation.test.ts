import { describe, expect, it } from 'vitest';
import { WaterError } from '../../src/errors';
import {
  angularVelocity,
  NO_ROTATION,
  rotateVector,
  rotationAround,
} from '../../src/math/quaternion';
import { massProperties } from '../../src/simulation/collider';
import { createSimulationConfig, type SimulationOptions } from '../../src/simulation/config';
import { EmitterFlow } from '../../src/simulation/emitter';
import { FixedStepClock } from '../../src/simulation/fixed-step-clock';
import { fillBox } from '../../src/simulation/seeding';

const options: SimulationOptions = {
  tank: { width: 2, height: 1, depth: 1 },
  cells: 90_000,
  gravity: [0, -9.81, 0],
  viscosity: 1e-6,
  maxFill: 0.5,
};

describe('createSimulationConfig', () => {
  it('rounds the tank to whole cells', () => {
    const { tank, gridSize, cellSize } = createSimulationConfig(options);
    expect(tank.width).toBeCloseTo(gridSize[0] * cellSize);
    expect(Math.abs(tank.width - 2)).toBeLessThanOrEqual(cellSize / 2);
  });

  it('spends about the same number of cells on any tank shape', () => {
    const cells = (tank: SimulationOptions['tank']) =>
      createSimulationConfig({ ...options, tank }).gridSize.reduce((a, b) => a * b);
    const ratio =
      cells({ width: 20, height: 3, depth: 5 }) / cells({ width: 1, height: 1, depth: 1 });
    expect(ratio).toBeGreaterThan(0.9);
    expect(ratio).toBeLessThan(1.1);
  });

  it.each([
    ['tank size', { tank: { width: 0, height: 1, depth: 1 } }],
    ['fill limit', { maxFill: 1.5 }],
    ['viscosity', { viscosity: -1 }],
    ['cell count', { cells: 0 }],
  ])('rejects an invalid %s', (_, override) => {
    expect(() => createSimulationConfig({ ...options, ...override })).toThrow(WaterError);
  });
});

describe('FixedStepClock', () => {
  it('carries leftover time into the next frame', () => {
    const clock = new FixedStepClock(0.004, 1 / 58);
    expect(clock.advance(0.01)).toBe(2);
    expect(clock.advance(0.01)).toBe(3);
  });

  it('never asks a slow device for more work than its limit', () => {
    const clock = new FixedStepClock(0.001, 1 / 58);
    for (const elapsed of [0.02, 0.05, 10]) {
      expect(clock.advance(elapsed)).toBeLessThanOrEqual(18);
    }
  });
});

describe('fillBox', () => {
  it('fills the box at the requested spacing without leaving it', () => {
    const positions = fillBox({ min: [0, 0, 0], max: [1, 0.5, 0.2] }, 0.1, Math.random);
    expect(positions).toHaveLength(10 * 5 * 2 * 3);
    for (let i = 0; i < positions.length; i += 3) {
      expect(positions[i]).toBeLessThan(1);
      expect(positions[i + 1]).toBeLessThan(0.5);
      expect(positions[i + 2]).toBeLessThan(0.2);
    }
  });
});

describe('EmitterFlow', () => {
  const emitter = {
    position: [0, 1, 0],
    velocity: [0, -2, 0],
    radius: 0.05,
  } as const;

  it('emits the right volume regardless of frame rate', () => {
    const spacing = 0.02;
    const expected = (Math.PI * 0.05 ** 2 * 2) / spacing ** 3;
    for (const fps of [30, 144]) {
      const flow = new EmitterFlow();
      let count = 0;
      for (let i = 0; i < fps; i++) count += flow.emit(emitter, 1 / fps, spacing).length / 3;
      expect(Math.abs(count - expected)).toBeLessThanOrEqual(1);
    }
  });

  it('emits nothing while disabled', () => {
    const closed = { ...emitter, enabled: false };
    expect(new EmitterFlow().emit(closed, 1, 0.02)).toHaveLength(0);
  });
});

describe('massProperties', () => {
  it('has no mass for a solid without a density', () => {
    expect(massProperties({ shape: 'sphere', position: [0, 0, 0], radius: 1 })).toBeNull();
  });

  it('weighs a box by its volume', () => {
    const box = { shape: 'box', position: [0, 0, 0], size: [1, 2, 3], density: 500 } as const;
    expect(massProperties(box)?.mass).toBeCloseTo(3000);
  });
});

describe('rotateVector', () => {
  it('turns counterclockwise around the axis', () => {
    const [x, y, z] = rotateVector(rotationAround([0, 1, 0], 90), [1, 0, 0]);
    expect(x).toBeCloseTo(0);
    expect(y).toBeCloseTo(0);
    expect(z).toBeCloseTo(-1);
  });
});

describe('angularVelocity', () => {
  it('measures the turn between two rotations', () => {
    const spin = angularVelocity(NO_ROTATION, rotationAround([0, 1, 0], 90), 0.5);
    expect(spin[0]).toBeCloseTo(0);
    expect(spin[1]).toBeCloseTo(Math.PI);
  });
});

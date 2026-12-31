import { describe, expect, it } from 'vitest';
import { rotateVector } from '../../src/math/quaternion';
import { poseAt } from '../../src/simulation/pose';

describe('poseAt', () => {
  const seen = { time: 2, motion: { velocity: [20, 0, -5], spin: [0, 2, 0] } } as const;

  it('goes on like the solid moved when it was last seen', () => {
    const { position, rotation } = poseAt({ position: [1, 1, 1] }, seen, 2.05);
    expect(position[0]).toBeCloseTo(2);
    expect(position[2]).toBeCloseTo(0.75);
    // To the left by 0.1 radians.
    expect(rotateVector(rotation, [1, 0, 0])[2]).toBeCloseTo(-Math.sin(0.1));
  });

  it('does not guess far ahead, or back', () => {
    expect(poseAt({ position: [0, 0, 0] }, seen, 60).position[0]).toBeLessThan(4);
    expect(poseAt({ position: [0, 0, 0] }, seen, 1).position[0]).toBe(0);
  });
});

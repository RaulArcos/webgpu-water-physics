import { describe, expect, it } from 'vitest';
import { WaterError } from '../../src/errors';
import { hitsBox } from '../../src/math/ray';
import type { Vec3 } from '../../src/math/vec3';
import { resolveAppearance } from '../../src/rendering/appearance';
import { parseColor } from '../../src/rendering/color';
import { OrbitCamera } from '../../src/rendering/orbit-camera';

describe('parseColor', () => {
  it('converts sRGB to linear', () => {
    expect(parseColor('#fff')).toEqual([1, 1, 1]);
    expect(parseColor('#808080')[0]).toBeCloseTo(0.2159, 3);
  });

  it('rejects anything that is not a hex color', () => {
    expect(() => parseColor('blue')).toThrow(WaterError);
  });
});

describe('resolveAppearance', () => {
  it('reaches the water color at the clarity distance', () => {
    const { absorption } = resolveAppearance({ waterColor: '#4080c0', clarity: 2 }, 1);
    const color = parseColor('#4080c0');
    absorption.forEach((a, i) => expect(Math.exp(-a * 2)).toBeCloseTo(color[i]!));
  });
});

describe('OrbitCamera', () => {
  const min: Vec3 = [-2, 0, -0.5];
  const max: Vec3 = [2, 1, 0.5];

  it.each([0.5, 1, 3])('keeps the whole box in frame at aspect ratio %s', (aspect) => {
    const camera = new OrbitCamera(min, max);
    for (let azimuth = 0; azimuth < 360; azimuth += 30) {
      camera.azimuth = azimuth;
      const { view, projection } = camera.frame(aspect);
      for (const x of [min[0], max[0]])
        for (const y of [min[1], max[1]])
          for (const z of [min[2], max[2]]) {
            const v = [0, 1, 2].map(
              (r) => view[r]! * x + view[4 + r]! * y + view[8 + r]! * z + view[12 + r]!,
            );
            const w = -v[2]!;
            expect(Math.abs((projection[0]! * v[0]!) / w)).toBeLessThan(1);
            expect(Math.abs((projection[5]! * v[1]!) / w)).toBeLessThan(1);
          }
    }
  });

  it('shoots a ray at the box through the middle of the screen', () => {
    const camera = new OrbitCamera(min, max);
    expect(hitsBox(camera.ray(0, 0, 1.5), min, max)).toBe(true);
    expect(hitsBox(camera.ray(0.99, 0.99, 1.5), min, max)).toBe(false);
  });

  it('follows its target', () => {
    const camera = new OrbitCamera(min, max);
    const before = camera.frame(1).position;
    camera.target = [camera.target[0] + 1, camera.target[1], camera.target[2]];
    const after = camera.frame(1).position;
    expect(after[0] - before[0]).toBeCloseTo(1);
    expect(after[2] - before[2]).toBeCloseTo(0);
  });

  it('looks out of an eye, which can lean', () => {
    const camera = new OrbitCamera(min, max);
    camera.eye = { position: [1, 2, 3], direction: [2, 0, 0], up: [0, 0, 1], fieldOfView: 90 };
    const { position, forward, view } = camera.frame(1);
    expect(position).toEqual([1, 2, 3]);
    expect(forward).toEqual([1, 0, 0]);
    // One metre ahead and one towards its top.
    const [x, y, z] = [0, 1, 2].map(
      (r) => view[r]! * 2 + view[4 + r]! * 2 + view[8 + r]! * 4 + view[12 + r]!,
    );
    expect(x).toBeCloseTo(0);
    expect(y).toBeCloseTo(1);
    expect(z).toBeCloseTo(-1);
  });

  it('does not go under the floor', () => {
    const camera = new OrbitCamera(min, max);
    camera.elevation = -40;
    expect(camera.elevation).toBeGreaterThan(0);
  });
});

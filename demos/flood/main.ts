import type { Collider } from 'webgpu-water-physics';
import { runDemo } from '../shared/run-demo';

const building = (x: number, z: number, height: number, width: number): Collider => ({
  shape: 'box',
  position: [x, height / 2, z],
  size: [width, height, width],
  color: '#a9a49a',
});

const crate = (x: number, z: number): Collider => ({
  shape: 'box',
  position: [x, 0.15, z],
  size: [0.3, 0.3, 0.3],
  density: 350,
  color: '#b5793f',
});

await runDemo({
  particles: 170_000,
  options: () => ({
    tank: { width: 6, height: 2, depth: 3 },
    fill: [{ min: [-3, 0, -1.5], max: [-1.5, 1.6, 1.5] }],
    colliders: [
      building(-0.4, -0.8, 1.3, 0.6),
      building(-0.4, 0.75, 0.8, 0.6),
      building(0.8, -0.1, 1.6, 0.65),
      building(1.9, -0.95, 0.9, 0.6),
      building(1.9, 0.9, 1.2, 0.6),
      crate(-1, 0),
      crate(0.2, -0.3),
      crate(0.3, 1.1),
      crate(1.3, 0.8),
      crate(2.5, 0),
    ],
    camera: { azimuth: 32, elevation: 28 },
  }),
});

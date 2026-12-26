import { rotationAround, type Collider, type Vec3 } from 'webgpu-water-physics';
import { runDemo } from '../shared/run-demo';

/** A sloped shelf that sends water towards +X when `degrees` is negative. */
const shelf = (position: Vec3, length: number, degrees: number): Collider => ({
  shape: 'box',
  position,
  size: [length, 0.12, 1.2],
  rotation: rotationAround([0, 0, 1], degrees),
  color: '#8d8a83',
});

await runDemo({
  particles: 60_000,
  options: () => ({
    tank: { width: 2.4, height: 2.6, depth: 1.2 },
    fill: 0.12,
    maxFill: 0.24,
    colliders: [
      shelf([-0.7, 1.95, 0], 1.1, -14),
      shelf([0.65, 1.4, 0], 1.2, 14),
      shelf([-0.65, 0.85, 0], 1.2, -14),
      { shape: 'sphere', position: [0.45, 0.5, 0.2], radius: 0.24 },
      { shape: 'box', position: [0.75, 0.2, -0.3], size: [0.4, 0.4, 0.4] },
    ],
    emitters: [
      { position: [-0.95, 2.3, -0.25], velocity: [1, -0.6, 0], radius: 0.13 },
      { position: [-0.95, 2.3, 0.25], velocity: [1, -0.6, 0], radius: 0.13 },
    ],
    camera: { azimuth: 24, elevation: 14 },
  }),
});

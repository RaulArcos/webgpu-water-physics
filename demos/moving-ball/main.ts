import type { SphereCollider } from 'webgpu-water-physics';
import { runDemo } from '../shared/run-demo';

await runDemo({
  particles: 140_000,
  options: () => ({ fill: 0.4 }),
  onStart: (water) => {
    const ball: SphereCollider = { shape: 'sphere', position: [0.6, 0.36, 0], radius: 0.17 };
    water.colliders.push(ball);
    water.onFrame(() => {
      const t = water.time;
      ball.position = [
        0.6 * Math.cos(t * 1.7),
        0.36 + 0.14 * Math.sin(t * 2.3),
        0.22 * Math.sin(t * 1.7),
      ];
    });
  },
});

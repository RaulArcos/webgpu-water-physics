import { rotationAround, type BoxCollider } from 'webgpu-water-physics';
import { runDemo } from '../shared/run-demo';

const PADDLE_X = -2.85;

await runDemo({
  particles: 160_000,
  options: () => ({
    tank: { width: 6, height: 1.4, depth: 1.6 },
    fill: 0.36,
    colliders: [
      {
        shape: 'box',
        position: [1.75, -0.05, 0],
        size: [3.6, 0.5, 1.6],
        rotation: rotationAround([0, 0, 1], 13),
        color: '#dcc79a',
      },
      { shape: 'sphere', position: [0.9, 0.42, 0.45], radius: 0.2, color: '#7c7a75' },
      { shape: 'sphere', position: [1.25, 0.44, -0.4], radius: 0.16, color: '#8a8781' },
    ],
    camera: { azimuth: 22, elevation: 18 },
  }),
  onStart: (water) => {
    const paddle: BoxCollider = {
      shape: 'box',
      position: [PADDLE_X, 0.6, 0],
      size: [0.24, 1.2, 1.6],
      color: '#8d8a83',
    };
    water.colliders.push(paddle);
    water.onFrame(() => {
      const push = 0.14 * (1 - Math.cos(water.time * 2.6));
      paddle.position = [PADDLE_X + push, 0.6, 0];
    });
  },
});

import { runDemo } from '../shared/run-demo';

await runDemo({
  particles: 50_000,
  options: () => ({
    tank: { width: 1.4, height: 1, depth: 1.4 },
    fill: 0.15,
    maxFill: 0.3,
    colliders: [{ shape: 'box', position: [0, 0.15, 0], size: [0.3, 0.3, 0.3] }],
    emitters: [{ position: [0, 0.34, 0], velocity: [0, 3, 0], radius: 0.06 }],
    camera: { elevation: 28 },
  }),
});

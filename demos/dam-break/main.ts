import { runDemo } from '../shared/run-demo';

await runDemo({
  particles: 95_000,
  options: () => ({
    fill: [{ min: [-1, 0, -0.5], max: [-0.35, 0.85, 0.5] }],
  }),
});

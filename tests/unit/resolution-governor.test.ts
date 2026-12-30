import { expect, it } from 'vitest';
import { ResolutionGovernor } from '../../src/rendering/resolution-governor';

const TARGET = 60;

/** Runs frames whose length depends on the size of the image. */
function run(governor: ResolutionGovernor, seconds: number, frameAt: (scale: number) => number) {
  for (let time = 0; time < seconds;) {
    const elapsed = frameAt(governor.scale);
    governor.update(elapsed, TARGET, 0.5);
    time += elapsed;
  }
}

/** Seconds, with so much of it for physics and the rest for each pixel. */
const frame = (physics: number, drawing: number) => (scale: number) =>
  Math.max(physics + drawing * scale ** 2, 1 / 75);

it('holds the frame rate through a splash, and is sharp again soon after', () => {
  const governor = new ResolutionGovernor();
  const splash = frame(0.006, 0.025);
  run(governor, 0.8, splash);
  expect(splash(governor.scale)).toBeLessThan(1 / 55);
  run(governor, 15, frame(0.006, 0.006));
  expect(governor.scale).toBe(1);
});

it('does not mind a single long frame', () => {
  const governor = new ResolutionGovernor();
  let count = 0;
  run(governor, 3, () => (count++ % 20 === 0 ? 0.12 : 1 / 75));
  expect(governor.scale).toBe(1);
});

it('stays sharp when only the physics is slow', () => {
  const governor = new ResolutionGovernor();
  run(governor, 2, frame(0.03, 0.0005));
  expect(governor.scale).toBe(1);
});

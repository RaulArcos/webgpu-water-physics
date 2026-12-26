import type { Water } from 'webgpu-water-physics';
import { onChoice } from './choice';

/** Sideways pull along and across the tank, in m/s². */
const STRENGTHS: Readonly<Record<string, readonly [along: number, across: number]>> = {
  calm: [0, 0],
  gentle: [0.3, 0.2],
  rough: [1.3, 0.8],
};
/** Seconds for the waves to build up or stop being driven. */
const BUILD_UP = 1.5;

/** Makes waves by rocking the tank. The strength comes from a group of `[data-waves]` buttons. */
export class Waves {
  #target = STRENGTHS.calm!;
  #along = 0;
  #across = 0;

  constructor(buttons: Iterable<HTMLElement>) {
    onChoice(buttons, (button) => (this.#target = STRENGTHS[button.dataset.waves!]!));
  }

  update(water: Water, elapsed: number): void {
    const follow = 1 - Math.exp(-elapsed / BUILD_UP);
    this.#along += (this.#target[0] - this.#along) * follow;
    this.#across += (this.#target[1] - this.#across) * follow;

    // The two directions have unrelated rhythms, so the pattern never settles. They stay clear of
    // the rhythms the water sloshes at by itself, about 0.6, 1.8 and 2.8 along the tank and 1.0 and
    // 2.9 across it. Hitting one would make the waves keep growing.
    const t = water.time;
    const [, down] = water.gravity;
    water.gravity = [this.#along * Math.sin(t * 2.3), down, this.#across * Math.sin(t * 2 + 1)];
  }
}

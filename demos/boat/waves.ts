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

  /**
   * `rhythm` is how fast to rock along and across the tank, in radians per second. Keep it clear of
   * the rhythms the water sloshes at by itself, or the waves keep growing. Two unrelated values
   * make a pattern that never settles.
   */
  constructor(
    buttons: Iterable<HTMLElement>,
    readonly rhythm: readonly [along: number, across: number],
  ) {
    onChoice(buttons, (button) => (this.#target = STRENGTHS[button.dataset.waves!]!));
  }

  update(water: Water, elapsed: number): void {
    const follow = 1 - Math.exp(-elapsed / BUILD_UP);
    this.#along += (this.#target[0] - this.#along) * follow;
    this.#across += (this.#target[1] - this.#across) * follow;

    const [along, across] = this.rhythm;
    const t = water.time;
    const [, down] = water.gravity;
    water.gravity = [
      this.#along * Math.sin(t * along),
      down,
      this.#across * Math.sin(t * across + 1),
    ];
  }
}

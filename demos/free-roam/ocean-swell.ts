import type { Swell, Water } from 'webgpu-water-physics';
import { onChoice } from '../boat/choice';

/**
 * Waves from slightly different directions and with unrelated lengths, so that they never repeat.
 * Heights are for rough water, in metres.
 */
const SWELLS: readonly Swell[] = [
  { height: 0.24, length: 7.3, direction: [1, 0.35] },
  { height: 0.13, length: 4.6, direction: [0.8, -0.45] },
  { height: 0.07, length: 2.9, direction: [0.6, 1] },
  { height: 0.035, length: 1.7, direction: [1, 0.1] },
];
/** Share of those heights. */
const STRENGTHS: Readonly<Record<string, number>> = { calm: 0.12, gentle: 0.45, rough: 1 };
/** Seconds for the waves to build up or die down. */
const BUILD_UP = 2;

/** Waves of the open sea. The strength comes from a group of `[data-waves]` buttons. */
export class OceanSwell {
  #target = STRENGTHS.gentle!;
  #strength = this.#target;

  constructor(buttons: Iterable<HTMLElement>) {
    onChoice(buttons, (button) => (this.#target = STRENGTHS[button.dataset.waves!]!));
  }

  update(water: Water, elapsed: number): void {
    this.#strength += (this.#target - this.#strength) * (1 - Math.exp(-elapsed / BUILD_UP));
    water.swell = SWELLS.map((swell) => ({ ...swell, height: swell.height * this.#strength }));
  }
}

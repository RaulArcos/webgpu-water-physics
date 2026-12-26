/**
 * Most time simulated in one frame: one frame at 60 Hz, with some room for jitter.
 *
 * Without a tight limit, a GPU that is slightly too slow gets longer frames, which ask for more
 * substeps, which make the frames longer still. This way the water just moves a little slower.
 */
const MAX_FRAME_SECONDS = 1 / 58;

/** Converts irregular frame times into a whole number of fixed substeps. */
export class FixedStepClock {
  #remainder = 0;

  constructor(readonly timeStep: number) {}

  advance(elapsed: number): number {
    const available = Math.min(Math.max(elapsed, 0), MAX_FRAME_SECONDS) + this.#remainder;
    const steps = Math.floor(available / this.timeStep);
    this.#remainder = available - steps * this.timeStep;
    return steps;
  }
}

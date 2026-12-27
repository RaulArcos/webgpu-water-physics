/** Converts irregular frame times into a whole number of fixed substeps. */
export class FixedStepClock {
  #remainder = 0;

  /**
   * `maxFrameSeconds` is the most time simulated in one frame. Without a tight limit, a GPU that is
   * slightly too slow gets longer frames, which ask for more substeps, which make the frames longer
   * still. This way the water just moves a little slower.
   */
  constructor(
    readonly timeStep: number,
    readonly maxFrameSeconds: number,
  ) {}

  /** Time that is left over since the last substep, as a share of one. */
  get ahead(): number {
    return this.#remainder / this.timeStep;
  }

  advance(elapsed: number): number {
    const available = Math.min(Math.max(elapsed, 0), this.maxFrameSeconds) + this.#remainder;
    const steps = Math.floor(available / this.timeStep);
    this.#remainder = available - steps * this.timeStep;
    return steps;
  }
}

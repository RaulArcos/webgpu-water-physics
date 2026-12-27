/** Seconds to measure before each decision. */
const MEASURE_SECONDS = 0.75;
/** The frame rate may be this far below the target. */
const TOLERANCE = 0.92;
const STEP = 0.8;
/** A smaller canvas has to speed things up by at least this much to be worth it. */
const WORTHWHILE = 1.04;
/** Seconds to wait before trying a sharper image again. Doubles every time that fails. */
const FIRST_RETRY_SECONDS = 4;
/** A longer frame means that the page was in the background. */
const LONGEST_FRAME_SECONDS = 1;

/** Finds the sharpest canvas that still reaches a frame rate. */
export class ResolutionGovernor {
  /** Share of the full resolution, up to 1. */
  scale = 1;
  #seconds = 0;
  #frames = 0;
  #sinceChange = 0;
  #retrySeconds = FIRST_RETRY_SECONDS;
  /** The frame rate before the last change, and the scale it had. */
  #before: { readonly fps: number; readonly scale: number } | null = null;

  /** Call every frame. Returns whether `scale` changed. */
  update(elapsed: number, targetFps: number, minScale: number): boolean {
    if (targetFps === 0) return this.#change(1);
    if (elapsed <= 0 || elapsed > LONGEST_FRAME_SECONDS) return false;
    this.#seconds += elapsed;
    this.#sinceChange += elapsed;
    this.#frames++;
    if (this.#seconds < MEASURE_SECONDS) return false;
    const fps = this.#frames / this.#seconds;
    this.#seconds = 0;
    this.#frames = 0;
    return this.#decide(fps, fps >= targetFps * TOLERANCE, minScale);
  }

  #decide(fps: number, isFastEnough: boolean, minScale: number): boolean {
    const before = this.#before;
    this.#before = null;
    if (before && before.scale < this.scale && !isFastEnough) {
      this.#retrySeconds *= 2;
      return this.#change(before.scale);
    }
    if (before && before.scale > this.scale && !isFastEnough && fps < before.fps * WORTHWHILE) {
      // The physics is what takes the time, so a blurry image would be for nothing.
      this.#retrySeconds *= 2;
      this.#change(before.scale);
      this.#sinceChange = -this.#retrySeconds;
      return true;
    }
    const wanted = isFastEnough
      ? this.#sinceChange > this.#retrySeconds
        ? Math.min(this.scale / STEP, 1)
        : this.scale
      : this.#sinceChange < 0
        ? this.scale
        : Math.max(this.scale * STEP, Math.min(minScale, 1));
    if (wanted === this.scale) return false;
    this.#before = { fps, scale: this.scale };
    return this.#change(wanted);
  }

  #change(scale: number): boolean {
    if (scale === this.scale) return false;
    this.scale = scale;
    this.#sinceChange = 0;
    return true;
  }
}

/** Seconds to measure before going back to a sharper image. */
const MEASURE_SECONDS = 0.75;
/** A splash lasts for a moment only, so the image gets smaller sooner than larger. */
const SLOW_SECONDS = 0.25;
const FEWEST_FRAMES = 5;
/** The frame rate may be this far below the target. */
const TOLERANCE = 0.92;
const STEP = 0.85;
/** Smallest share of the size to go down to at once. */
const LARGEST_DROP = 0.6;
/** A smaller canvas has to speed things up by at least this much to be worth it. */
const WORTHWHILE = 1.04;
/** Seconds to wait before trying a sharper image again. Doubles every time that fails. */
const FIRST_RETRY_SECONDS = 3;
const LONGEST_RETRY_SECONDS = 30;
/** A longer frame means that the page was in the background. */
const LONGEST_FRAME_SECONDS = 1;

/** Finds the sharpest canvas that still reaches a frame rate. */
export class ResolutionGovernor {
  /** Share of the full resolution, up to 1. */
  scale = 1;
  #seconds = 0;
  #frames = 0;
  #slowFrames = 0;
  #sinceChange = 0;
  #retrySeconds = FIRST_RETRY_SECONDS;
  /** The frame rate before the last change, and the scale it had. */
  #before: { readonly fps: number; readonly scale: number } | null = null;

  /** Call every frame. Returns whether `scale` changed. */
  update(elapsed: number, targetFps: number, minScale: number): boolean {
    if (targetFps === 0) return this.#change(1);
    if (elapsed <= 0 || elapsed > LONGEST_FRAME_SECONDS) return false;
    const slowest = 1 / (targetFps * TOLERANCE);
    this.#seconds += elapsed;
    this.#sinceChange += elapsed;
    this.#frames++;
    if (elapsed > slowest) this.#slowFrames++;
    // One long frame between many short ones says nothing about the size of the image.
    const isSlow = this.#slowFrames > this.#frames / 2;
    const wait = isSlow ? SLOW_SECONDS : MEASURE_SECONDS;
    if (this.#seconds < wait || this.#frames < FEWEST_FRAMES) return false;
    const fps = this.#frames / this.#seconds;
    this.#restart();
    return this.#decide(fps, targetFps, !isSlow, Math.min(minScale, 1));
  }

  #decide(fps: number, targetFps: number, isFastEnough: boolean, minScale: number): boolean {
    const before = this.#before;
    this.#before = null;
    if (isFastEnough) {
      if (this.scale === 1 || this.#sinceChange < this.#retrySeconds) return false;
      this.#before = { fps, scale: this.scale };
      return this.#change(Math.min(this.scale / STEP, 1));
    }
    if (before && before.scale < this.scale) {
      this.#waitLonger();
      return this.#change(before.scale);
    }
    if (before && before.scale > this.scale && fps < before.fps * WORTHWHILE) {
      // The physics is what takes the time, so a blurry image would be for nothing.
      this.#waitLonger();
      this.#change(before.scale);
      this.#sinceChange = -this.#retrySeconds;
      return true;
    }
    if (this.#sinceChange < 0) return false;
    const share = Math.sqrt(fps / targetFps);
    const wanted = this.scale * Math.min(Math.max(share, LARGEST_DROP), STEP);
    this.#before = { fps, scale: this.scale };
    return this.#change(Math.max(wanted, minScale));
  }

  #waitLonger(): void {
    this.#retrySeconds = Math.min(this.#retrySeconds * 2, LONGEST_RETRY_SECONDS);
  }

  #restart(): void {
    this.#seconds = this.#frames = this.#slowFrames = 0;
  }

  #change(scale: number): boolean {
    if (scale === this.scale) return false;
    this.scale = scale;
    this.#sinceChange = 0;
    this.#restart();
    return true;
  }
}

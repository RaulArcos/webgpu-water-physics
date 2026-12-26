/** Calls back every animation frame, but only while the element is on screen. */
export class FrameLoop {
  readonly #callback: (elapsed: number) => void;
  readonly #visibility: IntersectionObserver;
  #running = false;
  #visible = false;
  #request = 0;
  #previousTime: number | null = null;

  /** `callback` gets the seconds since the last frame, or 0 after a pause. */
  constructor(element: Element, callback: (elapsed: number) => void) {
    this.#callback = callback;
    this.#visibility = new IntersectionObserver((entries) => {
      this.#visible = entries.at(-1)?.isIntersecting ?? false;
      this.#update();
    });
    this.#visibility.observe(element);
  }

  get running(): boolean {
    return this.#running;
  }

  set running(value: boolean) {
    this.#running = value;
    this.#update();
  }

  destroy(): void {
    this.#visibility.disconnect();
    this.running = false;
  }

  #update(): void {
    const active = this.#running && this.#visible;
    if (active && !this.#request) {
      this.#previousTime = null;
      this.#request = requestAnimationFrame(this.#tick);
    } else if (!active && this.#request) {
      cancelAnimationFrame(this.#request);
      this.#request = 0;
    }
  }

  readonly #tick = (time: number): void => {
    this.#request = requestAnimationFrame(this.#tick);
    const elapsed = this.#previousTime === null ? 0 : (time - this.#previousTime) / 1000;
    this.#previousTime = time;
    this.#callback(elapsed);
  };
}

import { WaterError } from './errors';
import type { AppearanceOptions } from './rendering/appearance';
import type { PerformancePreset } from './performance';
import type { Quality } from './simulation/config';
import { createWater, type Water, type WaterOptions } from './water';

const STYLES = `
  :host { display: block; aspect-ratio: 16 / 9; }
  :host([hidden]) { display: none; }
  canvas { display: block; width: 100%; height: 100%; }
`;

/**
 * `<webgpu-water>`: the simulation as a plain HTML tag.
 *
 * Attributes are read when the element is added to the page. Children are shown instead if WebGPU
 * is not available. Fires `ready` once `water` can be used, or `error` with a `WaterError` in
 * `detail`.
 */
export class WebGPUWaterElement extends HTMLElement {
  #water: Water | null = null;
  /** Identifies the current start, so one that finishes after removal can be dropped. */
  #session: symbol | null = null;

  /** The running simulation, or null before `ready`. */
  get water(): Water | null {
    return this.#water;
  }

  connectedCallback(): void {
    void this.#start();
  }

  disconnectedCallback(): void {
    this.#session = null;
    this.#water?.destroy();
    this.#water = null;
  }

  async #start(): Promise<void> {
    const session = Symbol('session');
    this.#session = session;
    const root = this.shadowRoot ?? this.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = STYLES;
    const canvas = document.createElement('canvas');
    root.replaceChildren(style, canvas);

    try {
      const water = await createWater(canvas, {
        ...this.#readOptions(),
        onError: (error) => this.#fail(error),
      });
      if (this.#session !== session) {
        water.destroy();
        return;
      }
      this.#water = water;
      this.dispatchEvent(new Event('ready'));
    } catch (error) {
      if (this.#session === session) this.#fail(error);
    }
  }

  #fail(error: unknown): void {
    this.#water = null;
    this.shadowRoot?.querySelector('canvas')?.replaceWith(document.createElement('slot'));
    this.dispatchEvent(new CustomEvent('error', { detail: error }));
  }

  #readOptions(): WaterOptions {
    const text = (name: string) => this.getAttribute(name) ?? undefined;
    const number = (name: string) => {
      const value = this.getAttribute(name);
      if (value === null) return undefined;
      if (value.trim() === '' || !Number.isFinite(Number(value))) {
        throw new WaterError('invalid-option', `${name}="${value}" is not a number`);
      }
      return Number(value);
    };

    const waterColor = text('water-color');
    const floorColor = text('floor-color');
    const background = text('background');
    const appearance: AppearanceOptions = {
      ...(waterColor && { waterColor }),
      ...(floorColor && { floorColor: floorColor === 'none' ? null : floorColor }),
      ...(background && { background }),
    };
    const interactive = this.getAttribute('interactive') !== 'false';
    return {
      tank: {
        width: number('tank-width') ?? 2,
        height: number('tank-height') ?? 1,
        depth: number('tank-depth') ?? 1,
      },
      fill: number('fill'),
      viscosity: number('viscosity'),
      particles: number('particles'),
      // Unknown names are rejected by createWater.
      quality: text('quality') as Quality | undefined,
      performance: text('performance') as PerformancePreset | undefined,
      interaction: { stir: interactive, orbit: interactive },
      appearance,
    };
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'webgpu-water': WebGPUWaterElement;
  }
}

if (!customElements.get('webgpu-water')) {
  customElements.define('webgpu-water', WebGPUWaterElement);
}

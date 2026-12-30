import type { Water } from 'webgpu-water-physics';
import { element, field } from './elements';
import { gpuName } from './gpu-name';
import { PerformanceControls, type PerformanceSettings } from './performance-settings';

export interface Settings {
  particles: number;
  /** m/s² downwards */
  gravity: number;
  /** m²/s */
  viscosity: number;
  /** Metres */
  clarity: number;
  /** 1 is normal, 0 is none. */
  foam: number;
  color: string;
  performance: PerformanceSettings;
}

interface Slider {
  readonly key: 'particles' | 'gravity' | 'viscosity' | 'clarity' | 'foam';
  readonly label: string;
  readonly min: number;
  readonly max: number;
  /** Spreads the slider evenly over orders of magnitude. */
  readonly logarithmic?: boolean;
  readonly format: (value: number) => string;
}

const SLIDERS: readonly Slider[] = [
  {
    key: 'particles',
    label: 'Particles',
    min: 20_000,
    max: 2_000_000,
    logarithmic: true,
    format: formatCount,
  },
  { key: 'gravity', label: 'Gravity', min: 0, max: 15, format: (v) => `${v.toFixed(1)} m/s²` },
  {
    key: 'viscosity',
    label: 'Viscosity',
    min: 1e-6,
    max: 0.03,
    logarithmic: true,
    format: (v) => `${(v * 1e6).toLocaleString('en', { maximumSignificantDigits: 2 })}× water`,
  },
  { key: 'clarity', label: 'Clarity', min: 0.3, max: 12, format: (v) => `${v.toFixed(1)} m` },
  { key: 'foam', label: 'Foam', min: 0, max: 2, format: (v) => `${Math.round(v * 100)}%` },
];

const STATS = ['GPU', 'Frame rate', 'Frame time', 'Speed', 'Particles'] as const;
const STATS_INTERVAL_MS = 500;
const SLIDER_STEPS = 1000;

export interface PanelCallbacks {
  /** `key` is null when all settings were reset. */
  onChange: (settings: Settings, key: keyof Settings | null) => void;
  onRestart: () => void;
}

/** Live stats and settings, shown on top of every full-window demo. */
export class Panel {
  readonly settings: Settings;
  readonly #defaults: Settings;
  readonly #stats = new Map<string, HTMLElement>();
  readonly #refreshers: (() => void)[] = [];
  readonly #performance: PerformanceControls;
  /** Settings that need a new simulation wait for it. */
  readonly #apply: HTMLButtonElement;
  #hasNewCount = false;
  #water: Water | null = null;
  #frames = 0;
  #since = performance.now();
  #simulatedSince = 0;

  constructor(defaults: Settings, callbacks: PanelCallbacks) {
    this.#defaults = defaults;
    this.settings = { ...defaults, performance: { ...defaults.performance } };

    const root = element('details', { className: 'panel', open: innerWidth > 900 });
    root.append(element('summary', { textContent: 'Stats and settings' }));

    const list = element('dl');
    for (const name of STATS) {
      const value = element('dd', { textContent: '…' });
      this.#stats.set(name, value);
      list.append(element('dt', { textContent: name }), value);
    }
    this.#stats.get('GPU')!.textContent = gpuName();
    root.append(list);

    for (const slider of SLIDERS) root.append(this.#createSlider(slider, callbacks.onChange));
    root.append(this.#createColorField(callbacks.onChange));

    this.#performance = new PerformanceControls(this.settings.performance, () => {
      this.#apply.disabled = false;
    });
    root.append(this.#performance.root);

    this.#apply = element('button', {
      type: 'button',
      className: 'apply',
      textContent: 'Apply',
      disabled: true,
    });
    this.#apply.addEventListener('click', () => {
      this.#apply.disabled = true;
      callbacks.onChange(this.settings, this.#hasNewCount ? 'particles' : 'performance');
      this.#hasNewCount = false;
    });
    root.append(this.#apply);

    const reset = element('button', { type: 'button', textContent: 'Reset settings' });
    reset.addEventListener('click', () => {
      const { performance, ...rest } = this.#defaults;
      Object.assign(this.settings, rest);
      Object.assign(this.settings.performance, performance);
      this.#refreshers.forEach((refresh) => refresh());
      this.#apply.disabled = true;
      this.#hasNewCount = false;
      callbacks.onChange(this.settings, null);
    });
    const restart = element('button', { type: 'button', textContent: 'Restart water' });
    restart.addEventListener('click', callbacks.onRestart);
    const actions = element('div', { className: 'actions' });
    actions.append(restart, reset);
    root.append(actions);
    document.body.append(root);
  }

  /** Whether there are settings that wait to be applied. */
  get isWaiting(): boolean {
    return !this.#apply.disabled;
  }

  /** Points the stats at a new simulation. */
  watch(water: Water): void {
    this.#water = water;
    this.#performance.watch(water);
    this.#startInterval();
    water.onFrame(() => this.#countFrame());
  }

  /** Shows a new particle count without reporting a change. */
  setParticles(particles: number): void {
    this.settings.particles = particles;
    this.#refreshers.forEach((refresh) => refresh());
  }

  #startInterval(): void {
    this.#frames = 0;
    this.#since = performance.now();
    this.#simulatedSince = this.#water?.time ?? 0;
  }

  #countFrame(): void {
    this.#frames++;
    const elapsed = performance.now() - this.#since;
    if (elapsed < STATS_INTERVAL_MS || !this.#water) return;

    const show = (name: (typeof STATS)[number], text: string) => {
      this.#stats.get(name)!.textContent = text;
    };
    const speed = ((this.#water.time - this.#simulatedSince) * 1000) / elapsed;
    show('Frame rate', `${Math.round((this.#frames * 1000) / elapsed)} fps`);
    show('Frame time', `${(elapsed / this.#frames).toFixed(1)} ms`);
    show('Speed', `${Math.min(100, Math.round(speed * 100))}% of real time`);
    show('Particles', this.#water.particleCount.toLocaleString('en'));
    this.#startInterval();
  }

  #createSlider(slider: Slider, onChange: PanelCallbacks['onChange']): HTMLElement {
    const { key, min, max, logarithmic } = slider;
    const toValue = (t: number) => (logarithmic ? min * (max / min) ** t : min + (max - min) * t);
    const toPosition = (value: number) =>
      logarithmic ? Math.log(value / min) / Math.log(max / min) : (value - min) / (max - min);

    const input = element('input', { type: 'range', min: '0', max: String(SLIDER_STEPS) });
    const output = element('output');
    const refresh = () => {
      input.value = String(toPosition(this.settings[key]) * SLIDER_STEPS);
      output.textContent = slider.format(this.settings[key]);
    };
    refresh();
    this.#refreshers.push(refresh);

    input.addEventListener('input', () => {
      this.settings[key] = toValue(Number(input.value) / SLIDER_STEPS);
      output.textContent = slider.format(this.settings[key]);
      if (key === 'particles') {
        this.#hasNewCount = true;
        this.#apply.disabled = false;
      } else onChange(this.settings, key);
    });
    return field(slider.label, output, input);
  }

  #createColorField(onChange: PanelCallbacks['onChange']): HTMLElement {
    const input = element('input', { type: 'color' });
    const refresh = () => (input.value = this.settings.color);
    refresh();
    this.#refreshers.push(refresh);
    input.addEventListener('input', () => {
      this.settings.color = input.value;
      onChange(this.settings, 'color');
    });
    return field('Water color', input);
  }
}

function formatCount(value: number): string {
  return value >= 1e6 ? `${(value / 1e6).toFixed(2)}M` : `${Math.round(value / 1000)}k`;
}

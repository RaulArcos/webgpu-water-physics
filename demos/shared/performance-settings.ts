import {
  resolvePerformance,
  type LivePerformanceOptions,
  type PerformanceOptions,
  type PerformancePreset,
  type ResolvedPerformance,
  type Water,
} from 'webgpu-water-physics';
import { element, field } from './elements';

/** Everything in here has its own control in the panel. */
export interface PerformanceSettings {
  /** The preset, and what was changed after picking it. */
  options: PerformanceOptions;
  /** Use particles only in the demo's detail area. Undefined for demos without one. */
  detailArea?: boolean;
}

interface Choice {
  readonly key: Exclude<keyof PerformanceOptions, 'preset'>;
  readonly label: string;
  /** Text and value of each option. */
  readonly options: readonly (readonly [string, PerformanceOptions[Choice['key']]])[];
  /** Whether it needs a new simulation. */
  readonly restarts?: boolean;
}

const PRESETS: readonly (readonly [string, PerformancePreset])[] = [
  ['Quality', 'quality'],
  ['Balanced', 'balanced'],
  ['Speed', 'speed'],
];

const ON_OFF = [
  ['On', true],
  ['Off', false],
] as const;

const CHOICES: readonly Choice[] = [
  {
    key: 'stepSize',
    label: 'Physics steps',
    options: [
      ['Short', 0.4],
      ['Normal', 0.5],
      ['Long', 0.6],
      ['Longest', 0.65],
    ],
    restarts: true,
  },
  {
    key: 'maxWaterDepth',
    label: 'Steps sized for',
    options: [
      ['Tank height', 'tank'],
      ['Water depth', 'water'],
    ],
    restarts: true,
  },
  { key: 'compactParticles', label: 'Compact particles', options: ON_OFF, restarts: true },
  { key: 'keepSwirls', label: 'Longer wakes', options: ON_OFF, restarts: true },
  { key: 'liveFoamOnly', label: 'Skip unused foam', options: ON_OFF, restarts: true },
  {
    key: 'maxFoam',
    label: 'Most foam',
    options: [
      ['8k', 2 ** 13],
      ['32k', 2 ** 15],
      ['262k', 2 ** 18],
    ],
    restarts: true,
  },
  {
    key: 'rippleDetail',
    label: 'Ripples',
    options: [
      ['None', 0],
      ['Coarse', 2],
      ['Fine', 4],
    ],
    restarts: true,
  },
  {
    key: 'sortInterval',
    label: 'Sort particles',
    options: [
      ['Never', 0],
      ['Every 4 frames', 4],
      ['Every 16 frames', 16],
      ['Every 60 frames', 60],
    ],
  },
  { key: 'skipHiddenParticles', label: 'Skip hidden particles', options: ON_OFF },
  { key: 'smoothMotion', label: 'Smooth motion', options: ON_OFF },
  {
    key: 'surfaceScale',
    label: 'Water resolution',
    options: [
      ['Full', 1],
      ['Three quarters', 0.75],
      ['Half', 0.5],
    ],
  },
  {
    key: 'causticsInterval',
    label: 'Light patterns',
    options: [
      ['Every frame', 1],
      ['Every 2 frames', 2],
      ['Every 4 frames', 4],
    ],
  },
  { key: 'reflections', label: 'Reflections', options: ON_OFF },
  {
    key: 'targetFps',
    label: 'Lower resolution below',
    options: [
      ['Never', 0],
      ['30 fps', 30],
      ['60 fps', 60],
    ],
  },
];

/** The performance section of the panel. Shows what the running water really uses. */
export class PerformanceControls {
  readonly root = element('details', { className: 'performance' });
  readonly #settings: PerformanceSettings;
  readonly #selects = new Map<Choice, HTMLSelectElement>();
  readonly #preset: HTMLSelectElement;
  readonly #detailArea: HTMLSelectElement | null = null;
  #water: Water | null = null;

  /** `onRestart` is called for changes that need a new simulation. */
  constructor(settings: PerformanceSettings, onRestart: () => void) {
    this.#settings = settings;
    this.root.append(element('summary', { textContent: 'Performance' }));

    this.#preset = select(PRESETS, (preset) => {
      settings.options = { preset };
      this.#show(resolvePerformance(settings.options));
      onRestart();
    });
    this.root.append(field('Preset', this.#preset));

    if (settings.detailArea !== undefined) {
      this.#detailArea = select(
        [
          ['Whole sea', false],
          ['Around the boat', true],
        ],
        (value) => {
          settings.detailArea = value;
          onRestart();
        },
      );
      this.root.append(field('Particles in', this.#detailArea));
    }

    for (const choice of CHOICES) {
      const control = select(choice.options, (value) => {
        const change = { [choice.key]: value } as LivePerformanceOptions;
        settings.options = { ...settings.options, ...change };
        if (choice.restarts) onRestart();
        else this.#water?.setPerformance(change);
      });
      this.#selects.set(choice, control);
      this.root.append(field(choice.label, control));
    }
  }

  watch(water: Water): void {
    this.#water = water;
    const { preset = 'quality' } = this.#settings.options;
    this.#preset.selectedIndex = PRESETS.findIndex(([, value]) => value === preset);
    if (this.#detailArea) this.#detailArea.selectedIndex = Number(this.#settings.detailArea);
    this.#show(water.performance);
  }

  #show(performance: ResolvedPerformance): void {
    for (const [{ key, options }, control] of this.#selects) {
      control.selectedIndex = options.findIndex(([, value]) => value === performance[key]);
    }
  }
}

function select<T>(
  options: readonly (readonly [string, T])[],
  onPick: (value: T) => void,
): HTMLSelectElement {
  const control = element('select');
  for (const [text] of options) control.append(element('option', { textContent: text }));
  control.addEventListener('change', () => onPick(options[control.selectedIndex]![1]));
  return control;
}

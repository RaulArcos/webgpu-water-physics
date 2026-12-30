import {
  createWater,
  type DetailArea,
  type PerformanceOptions,
  type Water,
  type WaterOptions,
} from 'webgpu-water-physics';
import { checkSpeed, isPhone, startingParticles } from './device-speed';
import { hideLoadingOnceDrawn, showLoading } from './loading';
import { Panel, type Settings } from './panel';
import { showError } from './show-error';

const PHONE_OPTIONS: WaterOptions = {
  // The screens are so fine that extra pixels only cost time.
  pixelRatio: 1.25,
  // Phones often draw at 30 fps, for example to save battery.
  realTimeFps: 28,
};

export interface Demo {
  /** Particles to start with. Phones and slow devices get fewer, and the panel can change it. */
  particles: number;
  /** Called for every new simulation, so each one gets its own colliders and emitters. */
  options: (particles: number, detailArea: DetailArea | undefined) => WaterOptions;
  /** Offers to use particles in only this part of the tank. Phones start with that. */
  detailArea?: DetailArea;
  /** Computers start with this. Phones always start with `speed`. */
  performance?: PerformanceOptions;
  /** Metres of water that light gets through. */
  clarity?: number;
  color?: string;
  onStart?: (water: Water) => void;
}

/** Runs a demo in the page's canvas, with the stats and settings panel on top. */
export async function runDemo(demo: Demo): Promise<void> {
  const canvas = document.querySelector('canvas')!;
  let water: Water | null = null;
  /** Once someone picks a particle count, it is theirs. */
  let isPicked = false;
  const { detailArea } = demo;

  const start = async (settings: Settings) => {
    showLoading();
    water?.destroy();
    water = null;
    water = await createWater(canvas, {
      ...demo.options(settings.particles, settings.performance.detailArea ? detailArea : undefined),
      particles: settings.particles,
      performance: settings.performance.options,
      ...(isPhone && PHONE_OPTIONS),
      onError: showError,
    });
    applyLive(water, settings);
    demo.onStart?.(water);
    hideLoadingOnceDrawn(water);
    panel.watch(water);
    if (isPicked) return;
    checkSpeed(water, settings.particles, (particles) => {
      // Not while someone is busy with the settings.
      if (isPicked || panel.isWaiting) return;
      panel.setParticles(particles);
      void restart();
    });
  };

  // Starts run one after another, so quick changes never leave two simulations on one canvas.
  let queue = Promise.resolve();
  const restart = () => {
    queue = queue.then(() => start(panel.settings)).catch(showError);
    return queue;
  };

  const panel = new Panel(
    {
      particles: startingParticles(demo.particles),
      gravity: 9.81,
      viscosity: 1e-6,
      clarity: demo.clarity ?? 1.8,
      foam: 1,
      color: demo.color ?? '#5aa9b8',
      performance: {
        options: isPhone ? { preset: 'speed' } : (demo.performance ?? { preset: 'quality' }),
        ...(detailArea && { detailArea: isPhone }),
      },
    },
    {
      onRestart: () => water?.reset(),
      onChange: (settings, key) => {
        if (key === 'particles') isPicked = true;
        if (key === null) isPicked = false;
        if (key === 'particles' || key === 'performance' || key === null) void restart();
        else if (water) applyLive(water, settings);
      },
    },
  );
  await restart();
}

function applyLive(water: Water, settings: Settings): void {
  water.gravity = [0, -settings.gravity, 0];
  water.viscosity = settings.viscosity;
  water.setAppearance({
    waterColor: settings.color,
    clarity: settings.clarity,
    foam: settings.foam,
  });
}

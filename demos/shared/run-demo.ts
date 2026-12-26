import { createWater, type Water, type WaterOptions } from 'webgpu-water-physics';
import { Panel, type Settings } from './panel';
import { showError } from './show-error';

export interface Demo {
  /** Particles to start with. The panel can change it. */
  particles: number;
  /** Called for every new simulation, so each one gets its own colliders and emitters. */
  options: () => WaterOptions;
  onStart?: (water: Water) => void;
}

/** Runs a demo in the page's canvas, with the stats and settings panel on top. */
export async function runDemo(demo: Demo): Promise<void> {
  const canvas = document.querySelector('canvas')!;
  let water: Water | null = null;

  const start = async (settings: Settings) => {
    water?.destroy();
    water = null;
    water = await createWater(canvas, {
      ...demo.options(),
      particles: settings.particles,
      onError: showError,
    });
    applyLive(water, settings);
    demo.onStart?.(water);
    panel.watch(water);
  };

  // Starts run one after another, so quick changes never leave two simulations on one canvas.
  let queue = Promise.resolve();
  const restart = () => {
    queue = queue.then(() => start(panel.settings)).catch(showError);
    return queue;
  };

  const panel = new Panel(
    {
      particles: demo.particles,
      gravity: 9.81,
      viscosity: 1e-6,
      clarity: 0.6,
      color: '#5aa9b8',
    },
    {
      onRestart: () => water?.reset(),
      onChange: (settings, key) => {
        if (key === 'particles' || key === null) void restart();
        else if (water) applyLive(water, settings);
      },
    },
  );
  await restart();
}

function applyLive(water: Water, settings: Settings): void {
  water.gravity = [0, -settings.gravity, 0];
  water.viscosity = settings.viscosity;
  water.setAppearance({ waterColor: settings.color, clarity: settings.clarity });
}

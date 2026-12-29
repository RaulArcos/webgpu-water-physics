import type { Water } from 'webgpu-water-physics';

/** Particles a phone starts with. */
const PHONE_PARTICLES = 60_000;
const MIN_PARTICLES = 20_000;

/** Frames per second that count as too slow, and what to aim for instead. */
const SLOW_FPS = 20;
const TARGET_FPS = 30;
/** The first frames also compile shaders, so they say little about the speed. */
const WARM_UP_FRAMES = 3;
const MEASURE_SECONDS = 2;
/** A longer gap means that the page was in the background. */
const LONGEST_FRAME_SECONDS = 4;

export const isPhone =
  matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 600;

export function startingParticles(wanted: number): number {
  return isPhone ? Math.min(wanted, PHONE_PARTICLES) : wanted;
}

/** Measures the start of a simulation. If it is too slow, `onSlow` gets a lighter particle count. */
export function checkSpeed(
  water: Water,
  particles: number,
  onSlow: (particles: number) => void,
): void {
  if (particles <= MIN_PARTICLES) return;
  let warmUp = WARM_UP_FRAMES;
  let frames = 0;
  let seconds = 0;
  const stop = water.onFrame((elapsed) => {
    // Browsers slow down pages that nobody is using, which says nothing about the GPU.
    if (!document.hasFocus()) return;
    if (warmUp-- > 0 || elapsed > LONGEST_FRAME_SECONDS) return;
    frames++;
    seconds += elapsed;
    if (seconds < MEASURE_SECONDS) return;
    stop();
    const fps = frames / seconds;
    if (fps < SLOW_FPS) {
      onSlow(Math.max(Math.round((particles * fps) / TARGET_FPS), MIN_PARTICLES));
    }
  });
}

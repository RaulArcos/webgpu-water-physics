import type { Water } from 'webgpu-water-physics';
import { runDemo } from '../shared/run-demo';

const slider = document.querySelector<HTMLInputElement>('#speed')!;
const output = document.querySelector<HTMLOutputElement>('#speed-value')!;
let current: Water | null = null;

function showSpeed(): void {
  output.textContent = `${slider.valueAsNumber.toFixed(1)} m/s`;
}

slider.addEventListener('input', () => {
  showSpeed();
  if (current) current.stream = slider.valueAsNumber;
});
showSpeed();

await runDemo({
  particles: 200_000,
  options: () => ({
    tank: { width: 8, height: 1.4, depth: 4.2 },
    fill: 0.5,
    stream: slider.valueAsNumber,
    colliders: [
      {
        // No density, so the boat is held in place. The water comes from the left and the bow
        // points into it.
        shape: 'boat',
        position: [-0.6, 0.91, 0],
        rotation: [0, 1, 0, 0],
        size: [3, 1.2, 1.1],
        color: '#1f4e6b',
      },
    ],
    camera: { azimuth: 24, elevation: 24 },
  }),
  onStart: (water) => {
    current = water;
  },
});

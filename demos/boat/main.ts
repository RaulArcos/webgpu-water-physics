import type { BoatCollider, SphereCollider, Vec3 } from 'webgpu-water-physics';
import { runDemo } from '../shared/run-demo';
import { holdBuoy } from './buoy';
import { Helm } from './helm';
import { Waves } from './waves';

const ANCHORS: readonly Vec3[] = [
  [2.6, 0.5, -1.2],
  [-0.4, 0.5, 1.4],
  [-3.2, 0.5, -1.4],
];

const helm = new Helm(
  document.querySelectorAll<HTMLElement>('[data-command]'),
  document.querySelectorAll<HTMLElement>('[data-speed]'),
);
const waves = new Waves(document.querySelectorAll<HTMLElement>('[data-waves]'));

await runDemo({
  particles: 240_000,
  options: () => ({
    tank: { width: 11, height: 1.1, depth: 6.4 },
    fill: 0.42,
    camera: { azimuth: 28, elevation: 26 },
  }),
  onStart: (water) => {
    const boat: BoatCollider = {
      shape: 'boat',
      position: [0, 0.58, 0],
      size: [1.6, 0.66, 0.62],
      density: 420,
      color: '#1f4e6b',
    };
    const buoys = ANCHORS.map((position): SphereCollider => ({
      shape: 'sphere',
      position,
      radius: 0.16,
      density: 300,
      color: '#e8b13a',
    }));
    water.colliders.push(boat, ...buoys);
    helm.takeOver(boat);

    water.onFrame((elapsed) => {
      helm.update(elapsed);
      waves.update(water, elapsed);
      buoys.forEach((buoy, i) => holdBuoy(buoy, ANCHORS[i]!, boat));
    });
  },
});

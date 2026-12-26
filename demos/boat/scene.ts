import type {
  BoatCollider,
  CameraOptions,
  SphereCollider,
  TankSize,
  Vec3,
  Water,
} from 'webgpu-water-physics';
import { runDemo } from '../shared/run-demo';
import { holdBuoy } from './buoy';
import controls from './controls.html?raw';
import { Helm } from './helm';
import { Waves } from './waves';

export interface BoatScene {
  particles: number;
  tank: TankSize;
  /** Metres. */
  waterDepth: number;
  /** Where the buoys are anchored, seen from above. */
  buoys: readonly (readonly [x: number, z: number])[];
  /** See `Waves`. */
  waveRhythm: readonly [along: number, across: number];
  camera: CameraOptions;
  /** Keep the camera on the boat instead of on the middle of the tank. */
  followBoat?: boolean;
}

/** How high the middle of the boat floats above the water. */
const BOAT_RISE = 0.12;
/** Seconds the camera trails behind the boat. */
const CAMERA_LAG = 0.4;

/** Runs a sea with a boat to drive, buoys to hit and a choice of waves. */
export async function runBoatScene(scene: BoatScene): Promise<void> {
  const { tank, waterDepth } = scene;
  document.body.insertAdjacentHTML('beforeend', controls);
  const buttons = (name: string) => document.querySelectorAll<HTMLElement>(`[data-${name}]`);
  const helm = new Helm(buttons('command'), buttons('speed'));
  const waves = new Waves(buttons('waves'), scene.waveRhythm);
  const anchors = scene.buoys.map(([x, z]): Vec3 => [x, waterDepth, z]);

  await runDemo({
    particles: scene.particles,
    options: () => ({ tank, fill: waterDepth / tank.height, camera: scene.camera }),
    onStart: (water) => {
      const boat: BoatCollider = {
        shape: 'boat',
        position: [0, waterDepth + BOAT_RISE, 0],
        size: [1.6, 0.66, 0.62],
        density: 420,
        color: '#1f4e6b',
      };
      const buoys = anchors.map((position): SphereCollider => ({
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
        buoys.forEach((buoy, i) => holdBuoy(buoy, anchors[i]!, boat));
        if (scene.followBoat) follow(water, boat, elapsed);
      });
    },
  });
}

function follow({ camera }: Water, boat: BoatCollider, elapsed: number): void {
  const share = 1 - Math.exp(-elapsed / CAMERA_LAG);
  const [x, y, z] = camera.target;
  camera.target = [
    x + (boat.position[0] - x) * share,
    y, // Steady, so the waves are easy to see.
    z + (boat.position[2] - z) * share,
  ];
}

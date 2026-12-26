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
  /** Gets smaller when there are too few particles to fill it. */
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
/**
 * Largest distance between particles in metres. With more, the boat is only a few grid cells wide,
 * which makes it float badly.
 */
const MAX_SPACING = 0.07;
/** Metres between a buoy and the walls. */
const BUOY_CLEARANCE = 0.5;
/** Zoom that still shows most of a sea that had to shrink. */
const SMALL_SEA_ZOOM = 1.5;
/** Seconds the camera trails behind the boat. */
const CAMERA_LAG = 0.4;

/** Runs a sea with a boat to drive, buoys to hit and a choice of waves. */
export async function runBoatScene(scene: BoatScene): Promise<void> {
  const { waterDepth } = scene;
  document.body.insertAdjacentHTML('beforeend', controls);
  const buttons = (name: string) => document.querySelectorAll<HTMLElement>(`[data-${name}]`);
  const helm = new Helm(buttons('command'), buttons('speed'));
  const waves = new Waves(buttons('waves'));

  await runDemo({
    particles: scene.particles,
    options: (particles) => {
      const size = seaSize(scene, particles);
      const { width, height, depth } = scene.tank;
      const { camera } = scene;
      const { zoom = 1 } = camera;
      return {
        tank: { width: width * size, height, depth: depth * size },
        fill: waterDepth / height,
        // Keep the boat about as large on the screen.
        camera: { ...camera, zoom: Math.max(zoom * size, Math.min(zoom, SMALL_SEA_ZOOM)) },
      };
    },
    onStart: (water) => {
      const { width, depth } = water.tank;
      const anchors = scene.buoys
        .filter(([x, z]) => {
          return (
            Math.abs(x) < width / 2 - BUOY_CLEARANCE && Math.abs(z) < depth / 2 - BUOY_CLEARANCE
          );
        })
        .map(([x, z]): Vec3 => [x, waterDepth, z]);
      // Water sloshes faster in a shorter tank.
      const quickening = scene.tank.width / width;
      waves.rhythm = [scene.waveRhythm[0] * quickening, scene.waveRhythm[1] * quickening];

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

/** Share of the full length and depth of the sea that `particles` can fill, up to 1. */
function seaSize({ tank, waterDepth }: BoatScene, particles: number): number {
  const needed = (tank.width * tank.depth * waterDepth) / MAX_SPACING ** 3;
  return Math.min(Math.sqrt(particles / needed), 1);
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

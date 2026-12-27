import type {
  CameraOptions,
  DetailArea,
  SphereCollider,
  TankSize,
  Vec3,
  Water,
} from 'webgpu-water-physics';
import { runDemo } from '../shared/run-demo';
import { BOATS, createBoat } from './boats';
import { holdBuoy } from './buoy';
import { onChoice } from './choice';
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
  /** Offers to use particles only around the boat. */
  detailArea?: DetailArea;
  /** Keep the camera on the boat instead of on the middle of the tank. */
  followBoat?: boolean;
}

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

/** Runs a sea with a choice of boats to drive, buoys to hit and a choice of waves. */
export async function runBoatScene(scene: BoatScene): Promise<void> {
  const { waterDepth } = scene;
  document.body.insertAdjacentHTML('beforeend', controls);
  const buttons = (name: string) => document.querySelectorAll<HTMLElement>(`[data-${name}]`);
  const helm = new Helm(buttons('command'), buttons('speed'));
  const waves = new Waves(buttons('waves'));
  let boatType = BOATS.workboat!;
  /** Swaps the boat in the running simulation. */
  let changeBoat: (() => void) | null = null;
  onChoice(buttons('boat'), (button) => {
    boatType = BOATS[button.dataset.boat!]!;
    changeBoat?.();
  });

  await runDemo({
    particles: scene.particles,
    ...(scene.detailArea && { detailArea: scene.detailArea }),
    options: (particles, detailArea) => {
      const { width: detailWidth, depth: detailDepth } = detailArea ?? scene.tank;
      const share = filledShare(detailWidth * detailDepth * waterDepth, particles);
      // The sea around a detail area costs so little that it never has to shrink.
      const size = detailArea ? 1 : share;
      const { width, height, depth } = scene.tank;
      const { camera } = scene;
      const { zoom = 1 } = camera;
      return {
        tank: { width: width * size, height, depth: depth * size },
        fill: waterDepth / height,
        ...(detailArea && {
          detailArea: { width: detailWidth * share, depth: detailDepth * share },
        }),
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

      let boat = createBoat(boatType, [0, waterDepth, 0]);
      const buoys = anchors.map((position): SphereCollider => ({
        shape: 'sphere',
        position,
        radius: 0.16,
        density: 300,
        color: '#e8b13a',
      }));
      water.colliders.push(boat, ...buoys);
      helm.takeOver(boat, boatType);
      changeBoat = () => {
        const [x, , z] = boat.position;
        const next = createBoat(boatType, [x, waterDepth, z], helm.heading);
        water.colliders.splice(water.colliders.indexOf(boat), 1, next);
        boat = next;
        helm.takeOver(boat, boatType);
      };

      water.onFrame((elapsed) => {
        helm.update(elapsed);
        waves.update(water, elapsed);
        buoys.forEach((buoy, i) => holdBuoy(buoy, anchors[i]!, boat));
        const [x, , z] = boat.position;
        water.detailCenter = [x, z];
        if (scene.followBoat) follow(water, boat.position, elapsed);
      });
    },
  });
}

/** Share of the length and depth of `volume` that `particles` can fill, up to 1. */
function filledShare(volume: number, particles: number): number {
  return Math.min(Math.sqrt((particles * MAX_SPACING ** 3) / volume), 1);
}

function follow({ camera }: Water, [boatX, , boatZ]: Vec3, elapsed: number): void {
  const share = 1 - Math.exp(-elapsed / CAMERA_LAG);
  const [x, y, z] = camera.target;
  camera.target = [
    x + (boatX - x) * share,
    y, // Steady, so the waves are easy to see.
    z + (boatZ - z) * share,
  ];
}

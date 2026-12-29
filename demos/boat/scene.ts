import type { CameraOptions, DetailArea, TankSize, Vec3 } from 'webgpu-water-physics';
import { runDemo } from '../shared/run-demo';
import { createBuoy, holdBuoy } from './buoy';
import { Captain } from './captain';
import controls from './controls.html?raw';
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
/** Metres of still water below the simulated water, so that it looks like a sea and not like a pool. */
const STILL_WATER = 0.9;
/** Zoom that still shows most of a sea that had to shrink. */
const SMALL_SEA_ZOOM = 1.5;

/** Runs a sea with a choice of boats to drive, buoys to hit and a choice of waves. */
export async function runBoatScene(scene: BoatScene): Promise<void> {
  const { waterDepth } = scene;
  document.body.insertAdjacentHTML('beforeend', controls);
  const captain = new Captain(document);
  const waves = new Waves(document.querySelectorAll<HTMLElement>('[data-waves]'));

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
        appearance: { floorDepth: STILL_WATER },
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

      captain.board(water, waterDepth);
      const buoys = anchors.map(createBuoy);
      water.colliders.push(...buoys);

      water.onFrame((elapsed) => {
        captain.update();
        waves.update(water, elapsed);
        buoys.forEach((buoy, i) => holdBuoy(buoy, anchors[i]!, captain.boat));
        if (scene.followBoat) captain.follow(water, elapsed);
      });
    },
  });
}

/** Share of the length and depth of `volume` that `particles` can fill, up to 1. */
function filledShare(volume: number, particles: number): number {
  return Math.min(Math.sqrt((particles * MAX_SPACING ** 3) / volume), 1);
}

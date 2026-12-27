import { Captain } from '../boat/captain';
import controls from '../boat/controls.html?raw';
import { runDemo } from '../shared/run-demo';
import { BuoyField } from './buoy-field';
import { OceanSwell } from './ocean-swell';
import { Trip } from './trip';

const TANK_HEIGHT = 1;
const WATER_DEPTH = 0.4;
/** Metres around the boat that are made of particles, along x and z. */
const DETAIL = { width: 8, depth: 6.5 };
/** Metres. With more between particles, a boat is too few cells wide to float well. */
const MAX_SPACING = 0.07;
/**
 * Boats sink in too deep where the water is coarse compared with the hull. Lighter ones make up for it:
 * the density of a boat, relative to what it should be, for the finest and the coarsest water here.
 */
const FINE = { spacing: 0.05, density: 0.8 };
const COARSE = { spacing: MAX_SPACING, density: 0.62 };

document.body.insertAdjacentHTML('beforeend', controls);
const captain = new Captain(document);
const swell = new OceanSwell(document.querySelectorAll<HTMLElement>('[data-waves]'));
const trip = new Trip();
document.querySelector('.controls')!.prepend(trip.root);
document.querySelector<HTMLElement>('[data-waves="gentle"]')!.click();

/** Metres between particles in the current water. */
let spacing = MAX_SPACING;

await runDemo({
  particles: 160_000,
  // Half the resolution would show around the boat.
  performance: { preset: 'speed', surfaceScale: 0.75 },
  clarity: 0.5,
  color: '#2f7f95',
  options: (particles) => {
    const volume = DETAIL.width * DETAIL.depth * WATER_DEPTH;
    spacing = Math.min(Math.cbrt(volume / particles), MAX_SPACING);
    const share = Math.min(Math.sqrt((particles * MAX_SPACING ** 3) / volume), 1);
    return {
      endless: true,
      tank: { width: 32, height: TANK_HEIGHT, depth: 32 },
      fill: WATER_DEPTH / TANK_HEIGHT,
      detailArea: { width: DETAIL.width * share, depth: DETAIL.depth * share },
      camera: { azimuth: -62, elevation: 13, zoom: 1.5 * share },
      appearance: { background: 'sky', floorColor: '#12303c' },
      // There is water everywhere, so dragging is for looking around.
      interaction: { stir: false },
    };
  },
  onStart: (water) => {
    captain.board(water, WATER_DEPTH, boatDensity(spacing));
    const buoys = new BuoyField(water, WATER_DEPTH);
    water.onFrame((elapsed) => {
      captain.update(elapsed);
      captain.follow(water, elapsed);
      swell.update(water, elapsed);
      buoys.update(captain.boat);
      trip.update(captain.boat.position, elapsed);
    });
  },
});

function boatDensity(spacing: number): number {
  const coarseness = (spacing - FINE.spacing) / (COARSE.spacing - FINE.spacing);
  return FINE.density + (COARSE.density - FINE.density) * Math.max(coarseness, 0);
}

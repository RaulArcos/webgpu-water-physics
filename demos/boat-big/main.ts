import { runBoatScene } from '../boat/scene';

await runBoatScene({
  particles: 450_000,
  tank: { width: 22, height: 1, depth: 13 },
  // Shallower than the small sea, to spend the particles on area.
  waterDepth: 0.4,
  buoys: [
    [3, -1.5],
    [-2, 2.2],
    [7.5, 2.5],
    [8.5, -4],
    [1, -4.8],
    [-5, -3],
    [-8.5, 1],
    [-6, 4.6],
    [3.5, 4.8],
  ],
  // The water sloshes at about 1.9 and 2.4 along this tank, and 1.4 and 2.3 across it.
  waveRhythm: [2.2, 1.85],
  camera: { azimuth: 28, elevation: 24, zoom: 2.4 },
  followBoat: true,
  detailArea: { width: 9, depth: 7 },
});

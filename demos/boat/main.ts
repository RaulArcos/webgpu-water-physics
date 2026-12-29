import { runBoatScene } from './scene';

await runBoatScene({
  particles: 240_000,
  tank: { width: 11, height: 1.2, depth: 6.4 },
  waterDepth: 0.6,
  buoys: [
    [2.6, -1.2],
    [-0.4, 1.4],
    [-3.2, -1.4],
  ],
  // The water sloshes at about 0.7, 2.0 and 3.1 along this tank, and 1.2 and 3.2 across it.
  waveRhythm: [2.55, 2.1],
  camera: { azimuth: 28, elevation: 26, zoom: 0.92 },
});

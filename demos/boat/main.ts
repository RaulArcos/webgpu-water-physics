import { runBoatScene } from './scene';

await runBoatScene({
  particles: 240_000,
  tank: { width: 11, height: 1.1, depth: 6.4 },
  waterDepth: 0.46,
  buoys: [
    [2.6, -1.2],
    [-0.4, 1.4],
    [-3.2, -1.4],
  ],
  // The water sloshes at about 0.6, 1.8 and 2.8 along this tank, and 1.0 and 2.9 across it.
  waveRhythm: [2.3, 2],
  camera: { azimuth: 28, elevation: 26 },
});

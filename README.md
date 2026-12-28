# webgpu-water-physics

Particle-based water for the browser. MLS-MPM on WebGPU compute shaders, written in TypeScript.

<p>
  <img src="docs/images/boat.gif" width="49%" alt="A small workboat speeding across a tank, leaving a wake and bumping a buoy">
  <img src="docs/images/stream.gif" width="49%" alt="Water streaming past a boat that is held still">
</p>

**[Try it now](https://raularcos.github.io/water-demos/)**: all the demos, running in your browser.

These are the `boat` and `stream` demos at their default particle counts, about 200,000, rendered at full speed. A slower GPU shows them in slow motion.

No runtime dependencies, about 50 kB gzipped.

## Use it

It is not on npm yet. For now, clone the repo, run `npm install && npm run build`, and install it from the folder.

### As an HTML tag

```html
<script type="module">
  import 'webgpu-water-physics/element';
</script>

<webgpu-water fill="0.4" quality="medium">
  <p>Shown when WebGPU is not available.</p>
</webgpu-water>
```

| Attribute                                  | Default       |                                             |
| ------------------------------------------ | ------------- | ------------------------------------------- |
| `tank-width`, `tank-height`, `tank-depth`  | `2`, `1`, `1` | Metres                                      |
| `fill`                                     | `0.4`         | How full the tank starts, 0 to 1            |
| `quality`                                  | `medium`      | `low`, `medium`, `high` or `ultra`          |
| `particles`                                |               | Starting particle count. Replaces `quality` |
| `viscosity`                                | `0.000001`    | m²/s. Honey is about `0.005`                |
| `water-color`, `floor-color`, `background` |               | Hex colors. `floor-color="none"` hides it   |
| `performance`                              | `quality`     | `quality`, `balanced` or `speed`            |
| `interactive`                              | `true`        | `false` turns off dragging                  |

Attributes are read once, when the element is added to the page.

### From JavaScript

```ts
import { createWater, WaterError, type SphereCollider } from 'webgpu-water-physics';

const ball: SphereCollider = { shape: 'sphere', position: [0, 0.3, 0], radius: 0.15 };

try {
  const water = await createWater(document.querySelector('canvas')!, {
    tank: { width: 2, height: 1, depth: 1 },
    fill: 0.4,
    colliders: [ball],
  });

  let time = 0;
  water.onFrame((elapsed) => {
    time += elapsed;
    ball.position = [Math.sin(time) * 0.6, 0.3, 0];
  });
} catch (error) {
  if (error instanceof WaterError && error.code === 'unsupported') {
    // No WebGPU here. Show something else.
  }
}
```

Give the canvas a size in CSS. Lengths are in metres, Y is up, and the origin is the centre of the tank floor.

- `water.colliders` and `water.emitters` are plain arrays. Change them whenever you like.
- Foam and spray appear by themselves where the water breaks. Set `appearance.foam` from 0 (none) up; 1 is normal.
- `water.gravity`, `water.viscosity` and `water.setAppearance()` work while it runs.
- `water.camera` has an `azimuth`, `elevation`, `zoom` and `target`. Set `target` every frame to follow something.
- `play()`, `pause()`, `reset()` and `destroy()` do what they say.
- The simulation pauses by itself while it is off screen.

### Things that float

Give a collider a `density` in kg/m³ and the water carries it. Below 1000 it floats.

```ts
water.colliders.push({
  shape: 'boat', // or 'box', 'sphere'
  model: 'workboat', // or 'dinghy', 'freighter'
  position: [0, 0.6, 0],
  size: [0.8, 0.35, 0.35],
  density: 420,
});
```

Its `position` and `rotation` follow the simulation, so you can read them back.

Set `force` and `torque` to push or turn it, for example with an engine. `demos/boat` uses them to let you drive.

```ts
const boat = water.colliders[0];
boat.force = [110, 0, 0]; // newtons
boat.torque = [0, 45, 0]; // newton metres, turns left
```

Both stay on until you change them. Assign a new array each time instead of editing the old one.

### Flowing water

`stream` makes the water flow through the tank, like a wind tunnel for boats. Set `water.stream` to change the speed.

```ts
const water = await createWater(canvas, { stream: 1.6 }); // m/s, from left to right
```

A collider without a `density` stays where you put it, so the water has to go around it.

All options are documented in [`src/water.ts`](src/water.ts).

## Performance

More particles means a finer grid, smaller waves and a slower simulation. Set the count with `particles`, or pick a `quality`. The demos have a slider for it, next to the frame rate and GPU name.

GPU time per frame of the `boat-big` sea on a Radeon 780M, an integrated laptop GPU, at 1280 × 800 once the water has mixed:

| Setup                                 | Particles | GPU time |
| ------------------------------------- | --------- | -------- |
| `quality`                             | 425,000   | 19 ms    |
| `speed`                               | 425,000   | 10 ms    |
| `speed`, particles only near the boat | 94,000    | 4 ms     |

### Make it faster

`performance` takes a preset, your own options, or a preset with some options changed:

```ts
await createWater(canvas, { performance: 'speed' });
await createWater(canvas, { performance: { preset: 'speed', surfaceScale: 1 } });
```

| Option                  | `quality` | `balanced` | `speed`   |                                                              |
| ----------------------- | --------- | ---------- | --------- | ------------------------------------------------------------ |
| `stepSize`              | `0.5`     | `0.6`      | `0.65`    | Length of a physics step. Longer is faster, 0.7 is the limit |
| `maxWaterDepth`         | `'tank'`  | `'tank'`   | `'water'` | Deepest water to expect, or a number of metres               |
| `compactParticles`      | `false`   | `true`     | `true`    | 48 bytes per particle instead of 80                          |
| `maxFoam`               | 262,144   | 262,144    | 32,768    | Most foam particles                                          |
| `liveFoamOnly`          | `true`    | `true`     | `true`    | Skip foam slots that are empty                               |
| `sortInterval` *        | `16`      | `16`       | `16`      | Frames between sorting particles by position. 0 is never     |
| `skipHiddenParticles` * | `true`    | `true`     | `true`    | Do not draw particles deep inside the water                  |
| `smoothMotion` *        | `true`    | `true`     | `true`    | Slide everything between physics steps                       |
| `surfaceScale` *        | `1`       | `1`        | `0.5`     | Resolution of the water surface, 0.25 to 1                   |
| `causticsInterval` *    | `1`       | `2`        | `2`       | Frames between updates of the light on the floor             |
| `targetFps` *           | `0`       | `0`        | `30`      | Lower the resolution when the frame rate is below this       |
| `minPixelRatio` *       | `0.75`    | `0.75`     | `0.75`    | Lowest resolution `targetFps` may use                        |

Those with a * can change while it runs, with `water.setPerformance({ surfaceScale: 0.5 })`. The others need a new `createWater`. `water.performance` tells you what is in use.

With `maxWaterDepth: 'water'`, water that piles up much deeper than it started gets squashed. Leave it at `'tank'` for dam breaks and waterfalls.

### Large seas

`detailArea` uses particles for only a part of the tank. The rest is a flat wave surface that costs almost nothing. Move the area to follow something:

```ts
const water = await createWater(canvas, {
  tank: { width: 24, height: 1, depth: 14 },
  detailArea: { width: 9, depth: 7 },
  particles: 95_000,
});
water.onFrame(() => {
  water.detailCenter = [boat.position[0], boat.position[2]];
});
```

All particles go into the area, so the same count gives finer water, or fewer give the same water. Waves and wakes carry on outside it and things still float there, but splashes and foam only start inside. Waves from the sea lift the detailed water without pushing it.

### A sea without end

Add `endless` and the walls are gone. The tank then travels along with the detail area, so you can go as far as you like at the same cost:

```ts
const water = await createWater(canvas, {
  endless: true,
  tank: { width: 32, height: 1, depth: 32 }, // the part of the sea that is simulated
  detailArea: { width: 8, depth: 6.5 },
  particles: 160_000,
  performance: 'speed',
  swell: [
    { height: 0.2, length: 7, direction: [1, 0.3] }, // metres
    { height: 0.1, length: 4.5, direction: [0.8, -0.5] },
  ],
  appearance: { background: 'sky', floorColor: '#12303c', clarity: 0.5 },
});
```

- Move `water.detailCenter` like before. Positions of solids and of the camera keep counting from where you started.
- `swell` are waves from far away. Assign `water.swell` to change them while it runs. They work in any sea with a `detailArea`. Like the waves of the sea, they lift the detailed water and what floats in it, but do not break.
- Wakes fade out towards the edge of `tank`, and `appearance.haze` hides where the surface stops.
- There is room for 16 solids at a time, so add and remove them as you travel. `demos/free-roam` does that with its buoys.

You can try every option in the demos, under Performance in the panel.

If a GPU cannot keep up, the water moves in slow motion instead of freezing the page. On phones, start with `performance: 'speed'`, `quality: 'low'` or about 60,000 particles, `pixelRatio: 1.25` and `realTimeFps: 28`. The last one lets the water keep its real speed at 30 fps. On laptops with two GPUs, the browser decides which one runs the page. In Windows you can change that under Settings > System > Display > Graphics.

Needs a browser with WebGPU, on HTTPS or localhost.

If the water is missing or does not move on some device, open the `gpu-check` demo there. It tests the solver step by step, times the presets and prints a report to paste into an issue.

## Work on it

```sh
npm install
npm run dev        # demos at http://localhost:5199
npm test           # unit tests, plus physics tests on your GPU
npm run lint
npm run typecheck
```

[docs/architecture.md](docs/architecture.md) explains how it works and where to add things.

## License

[MIT](LICENSE)

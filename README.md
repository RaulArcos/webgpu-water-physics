# webgpu-water-physics

Particle-based water for the browser. MLS-MPM on WebGPU compute shaders, written in TypeScript.

<p>
  <img src="docs/images/boat.gif" width="49%" alt="A small workboat speeding across a tank, leaving a wake and bumping a buoy">
  <img src="docs/images/stream.gif" width="49%" alt="Water streaming past a boat that is held still">
</p>

These are the `boat` and `stream` demos at their default particle counts, about 200,000, rendered at full speed. A slower GPU shows them in slow motion.

No runtime dependencies, about 34 kB gzipped.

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

On a Radeon 780M, an integrated laptop GPU:

| Particles         | Frame rate | Speed            |
| ----------------- | ---------- | ---------------- |
| 20,000            | 165 fps    | Real time        |
| 95,000, splashing | 48 fps     | 76% of real time |
| 175,000, waves    | 62 fps     | 82% of real time |

If a GPU cannot keep up, the water moves in slow motion instead of freezing the page. On phones, start with `quality: 'low'` or about 60,000 particles, `pixelRatio: 1.25` and `realTimeFps: 28`. The last one lets the water keep its real speed at 30 fps. On laptops with two GPUs, the browser decides which one runs the page. In Windows you can change that under Settings > System > Display > Graphics.

Needs a browser with WebGPU, on HTTPS or localhost.

If the water is missing or does not move on some device, open the `gpu-check` demo there. It tests the solver step by step and prints a report to paste into an issue.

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

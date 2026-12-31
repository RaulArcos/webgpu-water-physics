# webgpu-water-physics

Particle-based water for the browser. MLS-MPM on WebGPU compute shaders, written in TypeScript.

<p>
  <img src="docs/images/ford.gif" width="49%" alt="A dump truck drives through a flooded road and throws up a wall of water">
  <img src="docs/images/workboat.gif" width="49%" alt="A workboat swerves from side to side at full speed and leaves a wake">
  <img src="docs/images/boat.gif" width="49%" alt="A small workboat speeding across a tank, leaving a wake and bumping a buoy">
  <img src="docs/images/hard-turns.gif" width="49%" alt="A catamaran seen from above weaves from side to side, leaving two trails of foam">
</p>

**[Try it now](https://raularcos.github.io/water-demos/)**: all the demos, running in your browser.

Everything moves by simulation. The upper two are from the `offroad` demo of [webgpu-solids-physics](https://github.com/RaulArcos/webgpu-solids-physics), which shares its tank with this engine, rendered frame by frame with more particles than it starts with. Below them, the `boat` demo here at its default particle count, about 200,000, and `offroad` again, recorded live. A slower GPU shows them in slow motion.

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
- `water.camera` has an `azimuth`, `elevation`, `zoom` and `target`. Set `target` every frame to follow something, or `eye` to look from a place of your choice, such as the seat of a driver.
- `water.poseOf(collider)` is where a solid is in the next picture. A camera that follows something needs it, see below.
- `play()`, `pause()`, `reset()` and `destroy()` do what they say.
- The simulation pauses by itself while it is off screen.

### Things that float

Give a collider a `density` in kg/m³ and the water carries it. Below 1000 it floats.

```ts
water.colliders.push({
  shape: 'boat', // or 'box', 'sphere'
  model: 'workboat', // or 'dinghy', 'freighter', 'catamaran'
  position: [0, 0.6, 0],
  size: [0.8, 0.35, 0.35],
  density: 420,
});
```

Its `position`, `rotation` and `motion` follow the simulation a few frames late, so you can read them back. A camera that follows something fast needs to know where it is now, or it stutters:

```ts
water.onFrame(() => {
  const { position, rotation } = water.poseOf(boat);
  water.camera.target = position;
  // Or on board:
  water.camera.eye = { position, direction: rotateVector(rotation, [1, 0, 0]) };
});
```

`ballast` moves its weight, in metres from its middle: lower makes it stiffer, and further back raises the bow.

Give it a propeller and a rudder and it becomes a boat you can drive. Both push the real water, so there is a wash behind it, it cannot steer while it stands still, and it does nothing with its propeller in the air.

```ts
const propeller = { position: [-0.35, -0.21, 0], radius: 0.1, thrust: 60 }; // metres and newtons
const rudder = { position: [-0.5, -0.21, 0], normal: [0, 0, 1], area: 0.03 }; // m²
Object.assign(water.colliders[0], { propellers: [propeller], fins: [rudder] });

propeller.thrust = -30; // reverse
rudder.normal = [-0.5, 0, 0.87]; // 30 degrees to the left
```

Both are drawn as well. Put the propeller low, just under the keel at the stern: a moving hull leaves a hollow behind it, and a propeller in there draws air. It also needs water below it, so give a boat a sea that is deeper than its propeller reaches. A boat can have several of each, up to 96 in one tank: with two propellers that work against each other it turns on the spot. `demos/boat/machinery.ts` has a complete example.

`force` and `torque` push or turn a solid directly, in newtons and newton metres. Assign a new array to change them.

### Flowing water

`stream` makes the water flow through the tank, like a wind tunnel for boats. Set `water.stream` to change the speed.

```ts
const water = await createWater(canvas, { stream: 1.6 }); // m/s, from left to right
```

A collider without a `density` stays where you put it, so the water has to go around it.

`visible: false` leaves a collider out of the picture. The water still feels it. `steady: true` carries a big ship by the shape of its hull, for shallow water where few particles fit under it. A `steady` ship does not tilt with its speed. With `keelGap` instead, the water flows through that many metres at the bottom of a boat, so that it does not push a shallow sea ahead of it, and still lifts and tilts the rest. That part still slides easily along the hull and hard across it. `hollow: true` makes a box an open container that keeps water out, or in.

### Sand, dirt and other solids

[webgpu-solids-physics](https://github.com/RaulArcos/webgpu-solids-physics) shares a tank with the water through the `extensions` option. Water soaks it, carries it away and is held back by it.

```ts
import { createSolidsLayer } from 'webgpu-solids-physics/water';

const water = await createWater(canvas, {
  fill: 0.3,
  extensions: [createSolidsLayer({ fill: [{ material: 'sand', height: (x) => 0.2 + 0.2 * x }] })],
});
```

You can write your own extension too. [`src/extension.ts`](src/extension.ts) describes what it gets and what it has to do.

All options are documented in [`src/water.ts`](src/water.ts).

## Performance

More particles means a finer grid, smaller waves and a slower simulation. Set the count with `particles`, or pick a `quality`. The demos have a slider for it, next to the frame rate and GPU name.

GPU time per frame of a sea with a boat on a Radeon 780M, an integrated laptop GPU, at 1280 × 800 and 60 frames per second:

| Setup                                 | Particles | GPU time |
| ------------------------------------- | --------- | -------- |
| `quality`                             | 345,000   | 13 ms    |
| `speed`                               | 345,000   | 6 ms     |
| `speed`, particles only near the boat | 86,000    | 3 ms     |

### Make it faster

`performance` takes a preset, your own options, or a preset with some options changed:

```ts
await createWater(canvas, { performance: 'speed' });
await createWater(canvas, { performance: { preset: 'speed', surfaceScale: 1 } });
```

| Option                  | `quality` | `balanced` | `speed`   |                                                                   |
| ----------------------- | --------- | ---------- | --------- | ----------------------------------------------------------------- |
| `stepSize`              | `0.5`     | `0.6`      | `0.65`    | Length of a physics step. Longer is faster, 0.7 is the limit      |
| `maxWaterDepth`         | `'tank'`  | `'tank'`   | `'water'` | Deepest water to expect, or a number of metres                    |
| `compactParticles`      | `false`   | `true`     | `true`    | 48 bytes per particle instead of 80                               |
| `keepSwirls`            | `true`    | `true`     | `false`   | Swirls and wakes last several times longer. 16 bytes more         |
| `maxFoam`               | 262,144   | 262,144    | 32,768    | Most foam particles                                               |
| `liveFoamOnly`          | `true`    | `true`     | `true`    | Skip foam slots that are empty                                    |
| `rippleDetail`          | `4`       | `4`        | `4`       | Ripples along each side of a grid cell, up to 8. 0 is none        |
| `sortInterval` *        | `16`      | `16`       | `16`      | Frames between sorting particles by position. 0 is never          |
| `skipHiddenParticles` * | `true`    | `true`     | `true`    | Do not draw particles deep inside the water                       |
| `largestDrop` *         | `6`       | `6`        | `6`       | Pixels from which a loose drop close by is drawn as 8. 0 is never |
| `smoothMotion` *        | `true`    | `true`     | `true`    | Slide everything between physics steps                            |
| `surfaceScale` *        | `1`       | `1`        | `0.5`     | Resolution of the water surface, 0.25 to 1                        |
| `causticsInterval` *    | `1`       | `2`        | `2`       | Frames between updates of the light on the floor                  |
| `reflections` *         | `true`    | `true`     | `false`   | Mirror boats, machines and the shore, not only the sky            |
| `targetFps` *           | `0`       | `0`        | `30`      | Lower the resolution when the frame rate is below this            |
| `minPixelRatio` *       | `0.75`    | `0.75`     | `0.75`    | Lowest resolution `targetFps` may use                             |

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
  const { position } = water.poseOf(boat);
  water.detailCenter = [position[0], position[2]];
});
```

All particles go into the area, so the same count gives finer water, or fewer give the same water. Waves and wakes carry on outside it and things still float there, but splashes and foam only start inside. Waves from the sea lift the detailed water without pushing it.

### Deep water

A shallow tank is cheap to simulate but looks like a pool. `appearance: { floorDepth: 0.9 }` draws 0.9 m of still water below it, down to a lower floor, for next to no cost. It is only drawn: solids still stop at the bottom of the tank, so use it for boats and other things that float.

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
- `horizon` is how far away the sea ends, in metres.
- `seabed` puts land in it: the height of the bottom anywhere on the map. The water stays out of the land and its waves calm down behind it, but drawing the land is up to an extension.
- There is room for 24 solids at a time, so add and remove them as you travel. `demos/free-roam` does that with its buoys.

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

## Credits

The methods behind it come from these papers:

- The solver, MLS-MPM: [A Moving Least Squares Material Point Method with Displacement Discontinuity and Two-Way Rigid Body Coupling](https://doi.org/10.1145/3197517.3201293), Hu et al., 2018.
- How particles carry their local motion: [The Affine Particle-In-Cell Method](https://doi.org/10.1145/2766996), Jiang et al., 2015. The extra terms of `keepSwirls` are close to those in [A Polynomial Particle-In-Cell Method](https://doi.org/10.1145/3130800.3130878), Fu et al., 2017.
- Where foam starts: [Unified spray, foam and air bubbles for particle-based fluids](https://doi.org/10.1007/s00371-012-0697-9), Ihmsen et al., 2012.
- Smoothing the particles into one surface: [A Narrow-Range Filter for Screen-Space Fluid Rendering](https://doi.org/10.1145/3203201), Truong and Yuksel, 2018.

## License

[MIT](LICENSE)

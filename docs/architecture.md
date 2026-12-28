# Architecture

## Layers

```
element.ts          <webgpu-water> tag
water.ts            public API: wires everything together, owns the frame
├── simulation/     the physics. No DOM, no rendering
├── rendering/      draws a simulation. Only reads its particle buffer
├── interaction/    pointer input to camera and stirring
├── gpu/            device setup and shared struct layouts
└── math/           vectors, matrices, rays, random numbers
```

`simulation/` never imports from `rendering/` or `interaction/`. That is what lets the physics tests run in Node, and what would let someone use the solver with another renderer.

## Units

The public API uses metres and seconds. The solver uses cells and substeps, so the cell size and timestep are both 1 and disappear from the shaders. `simulation/config.ts` is the only place that decides the conversion. `FluidSimulation` applies it to its inputs.

## Shared structs

Structs used by both TypeScript and WGSL are defined once, with `defineStruct` in the `layouts.ts` files. It computes the byte offsets and generates the WGSL. Never write one of these structs by hand in a shader.

Shaders copy them from and to storage buffers with the generated `load...` and `store...` functions, never as a whole with `particles[i]`. Drivers of Adreno GPUs, found in most Android phones, get some whole copies wrong or refuse the shader.

## One substep

1. **`particles-to-grid.wgsl`**: each particle adds mass, momentum and pressure forces to the 27 nodes around it. WGSL has no float atomics, so sums are in fixed point.
2. **`update-grid.wgsl`**: momentum becomes velocity. Gravity, stirring and colliders are applied here.
3. **`move-colliders.wgsl`**: floating solids take the momentum the water gave them, then move and turn.
4. **`grid-to-particles.wgsl`**: particles read the velocity back, move, and update their density.

A frame runs as many substeps as fit in the elapsed time (`FixedStepClock`).

## Foam

`foam.ts` keeps a second set of particles for air: spray, surface foam and bubbles. They follow the water and never push it. Two stages run once per frame, after the substeps:

1. **`move-foam.wgsl`**: how much water is around a particle decides what it is. In the air it flies, in the water it rises, and at the surface it drifts with the flow. That is what gathers foam into streaks.
2. **`spawn-foam.wgsl`**: water at the surface that is fast and turbulent gives off new ones. Turbulence is a speed difference in m/s, so the amount does not depend much on the particle count.

They are stored in a ring of `maxFoam`, where new ones replace the oldest. With `liveFoamOnly`, a list of those alive decides how much both the stages and the renderer do, through indirect dispatches and draws. With `appearance.foam` at 0, neither the stages nor the foam pass run.

## Making it faster

`performance.ts` holds every option and the presets. Each one works alone, and none is needed for the water to be right.

- **Sorting** (`particle-sorter.ts`): a counting sort with a prefix sum, every few frames. Particles that are close in the water become close in memory. The key is half a cell, not a whole one. With whole cells, neighbouring invocations add to the same nodes at the same time, and waiting for each other costs more than the sorting gains. Fresh water is already in order, so sorting only pays off once it has mixed. Sorted particles are recycled by `id`, because their place no longer tells their age.
- **Particle formats** (`particle-format.ts`): shaders go through `particlePosition` and similar functions, so they do not know whether particles take 80 or 48 bytes.
- **Step length** (`config.ts`): follows from the speed of sound, which follows from the deepest water expected.
- **Surface list** (`find-surface.wgsl`): particles with full cells on all sides are left out of the depth pass. Thickness still needs all of them.
- **Smooth motion**: `FixedStepClock.ahead` is the time not simulated yet. Shaders move what they draw by velocity times that.
- **Automatic resolution** (`resolution-governor.ts`): goes back up if fewer pixels did not help.

## The sea around the particles

With `detailArea`, `config.gridSize` is a window that moves through a larger tank (`config.worldSize`).

- The grid wraps around in memory (`storedCell` in `window.wgsl`), so moving the window copies nothing. Particles that fall off the back come in at the front as still water.
- Around it, `sea.ts` solves the linear shallow water equations with one height per cell of the tank.
- Towards the open sides of the window, the particles count less and the sea counts more (`particleShare`). The sea takes over the height and flow that the particles give up, so waves carry on. Where the window touches the tank, its side is a wall.
- At the border, both surfaces are drawn. The sea comes up through the particles while they dive under it (`DIVE` and `SINK` in the shaders), which hides where one ends.
- The two surfaces never quite meet there, and light would draw that ridge as the outline of the window. So the slopes and the light on the floor come from `seaMap` around the border (`merging.wgsl`), and turn into those of the particles further in.
- Foam moves with the sum of both, `share` of the particles and all of the sea. With the particles alone it would pile up along the edge, where they are slowed down.
- This goes one way. Waves of the sea lift and tilt the particles when drawn (`seaMap`), but the solver does not feel them.
- `squashedDepth` tells how high the particles stand under their own weight, so both surfaces meet.
- Solids are pushed by the particles inside the window and by a buoyancy formula outside it, blended at the edge.

### Decisions worth knowing

- **Walls are mirrors.** A node outside the tank is its reflection inside, with the velocity through the wall reversed (`nodeAt` in `kernel.wgsl`). An earlier version clamped velocities at the walls and corrected the density next to them. That added energy, and still water boiled.
- **Density is tracked per particle.** Each particle follows its own density through the flow and drifts slowly towards the measured one. Using the measurement directly is noisy enough to keep the water moving forever.
- **A stream is a tank without ends.** With the `stream` option, nodes past one end of the tank are the ones at the other end, and particles come back around. Water is only driven near that seam (`drive` in `update-grid.wgsl`), which also calms the wake before it reaches the front again. Everywhere else the flow is left to the solver. Solids do not loop, so keep them away from the ends.
- **Bulk viscosity.** Water here is slightly compressible, so a pool would ring like a spring. This damps only compression and leaves waves alone.
- **Floating solids live on the GPU.** Whatever momentum a solid takes from the water in `update-grid.wgsl` is handed to it as force and torque. Buoyancy is not a formula, it follows from the water pressure. `ColliderSet` uploads user changes and reads poses back a few frames later.
- **Boats have two shapes.** The water feels a simple hull and what stands on it (`boatDistance` in `collider.wgsl`). The renderer draws a detailed one with the same outline (`boat.wgsl`), because a mast is thinner than a grid cell. Every model shares one hull outline and carries its weight low and towards the stern, where the hull is fullest, so it floats level and rights itself.
- **Density next to solids is corrected.** Without it, water packs too tightly against a hull and lifts it too little. The tests compare floating depth with Archimedes.
- **At most one 60 Hz frame of work per frame,** unless `realTimeFps` says otherwise. A slightly slow GPU would otherwise ask itself for more and more substeps.
- **Speed of sound.** Real water would need far smaller timesteps. We use a much slower one, which lets a deep pool compress by a few percent.

The physics tests in `tests/gpu` cover each of these.

### Without walls

With `endless`, the tank itself travels too (`drift.ts`). Everything on the GPU still counts from the corner of the tank, so numbers stay small and 32 bit floats stay exact at any distance.

- When the window gets 16 cells away from the middle, the tank moves under it. The `shift-*.wgsl` stages subtract that from all positions, once, before the first substep.
- The grid and the sea wrap around in memory, so they are not copied. `gridOffset` and `seaOffset` say where cell 0 is stored.
- Only the CPU knows the total, `FluidSimulation.drift`. It is added when poses are read back and subtracted from the camera. Anything that takes world positions has to do the same.
- Solids have no floor or lid to hit either (`move-colliders.wgsl`), so a boat in high waves cannot run aground. What is heavier than water sinks for good.
- `lift` is how far the waves raise a solid, and `rise` is its change per substep. The renderer needs both to draw a boat at the exact time of the frame, like the water. Otherwise it jitters.
- Near the edge of the tank, `calming` in `sea.wgsl` ends the waves, since there is no wall to stop them.
- The surface goes on past the tank in rings of growing quads (`sea-surface.wgsl`), up to where the haze has hidden it.

`swell.ts` adds waves that nobody has to simulate, because the sea is linear and they solve it on their own. Their phase is worked out with 64 bits on the CPU, so they line up wherever the tank is.

## One image

1. **Caustics**: draw the water height from above, blur it, and compute how the surface focuses sunlight.
2. **Particle depth**: draw particles as spheres and keep the nearest depth.
3. **Smoothing**: a narrow-range filter melts the spheres into one surface.
4. **Thickness**: add up how much water is behind each pixel, at half resolution.
5. **Foam**: paint foam onto the surface as soft patches with a lace texture, and spray as dots, at half resolution (`foam-pass.ts`).
6. **Composite**: rebuild the normal, then refract, reflect, absorb and add foam. The lace is cut out of the summed density here, so thin foam is threads and thick foam is solid.

The floor and colliders are not meshes. `scene.wgsl` traces them analytically, so a refracted ray sees the right part of the scene, not a shifted copy of the screen.

## Where to add things

| To add               | Change                                                                                                    |
| -------------------- | --------------------------------------------------------------------------------------------------------- |
| A collider shape     | `collider.ts` (type, id, mass), `colliderSurface` in `collider.wgsl`, `intersectCollider` in `scene.wgsl` |
| A force              | `update-grid.wgsl`, with its settings in `SimulationParams`                                               |
| An appearance option | `appearance.ts`, `FrameLayout`, then the shader that uses it                                              |
| A render pass        | Use the helpers in `pipelines.ts`. `caustics.ts` is a complete example                                    |
| A demo               | A folder in `demos/` with an `index.html`. It is picked up automatically                                  |

## Known limits

- Floating solids bounce off the tank walls but pass through each other and through fixed solids. The boat demo pushes its buoys aside itself, in `buoy.ts`.
- Floating depth is within about 10% of the solid's height. Solids thinner than a few cells are unreliable.
- Only what is on screen is reconstructed, so water hidden behind other water is not refracted.
- Fine spray can look streaky, because the smoothing filter runs horizontally and then vertically.
- In the sea around a `detailArea`, all waves travel at the same speed. Short ones are too fast. Those of `swell` have the right speed.
- In an `endless` sea, solids outside the tank only follow the swell, and foam that falls out of the tank is gone.
- Writing particles to the grid is still the slowest stage, because of the atomic adds. Merging the writes of neighbouring particles in private memory did not make it faster.

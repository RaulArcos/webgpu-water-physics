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

They are stored in a ring of at most 262,144, where new ones replace the oldest. With `appearance.foam` at 0, neither the stages nor the foam pass run.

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
- Writing particles to the grid takes about 80% of the solver's time, because of the atomic adds. Sorting particles by cell made a step about 1.5 times faster in a test. Merging the writes of neighbouring particles should help more.

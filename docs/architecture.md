# Architecture

## Layers

```
element.ts          <webgpu-water> tag
water.ts            public API: wires everything together, owns the frame
extension.ts        what another simulation in the same tank gets and has to do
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

1. **`particles-to-grid.wgsl`**: each particle adds mass, momentum and pressure forces to the 27 nodes around it. WGSL has no float atomics, so sums are in fixed point. A workgroup first adds up its 64 particles in its own fast memory and then writes the sums.
2. **`update-grid.wgsl`**: momentum becomes velocity. Gravity, stirring and colliders are applied here.
   - **`run-machinery.wgsl`**, only if there are any: propellers and fins push the water around them, and it pushes back.
3. **`move-colliders.wgsl`**: floating solids take the momentum the water gave them, then move and turn.
4. **`grid-to-particles.wgsl`**: particles read the velocity back, move, and update their density.

A frame runs as many substeps as fit in the elapsed time (`FixedStepClock`).

## Foam

`foam.ts` keeps a second set of particles for air: spray, surface foam and bubbles. They follow the water and never push it. Two stages run once per frame, after the substeps:

1. **`move-foam.wgsl`**: how much water is around a particle decides what it is. In the air it flies, in the water it rises, and at the surface it drifts with the flow. That is what gathers foam into streaks.
2. **`spawn-foam.wgsl`**: water at the surface that is fast and turbulent gives off new ones. Turbulence is a speed difference in m/s, so the amount does not depend much on the particle count.

They are stored in a ring of `maxFoam`, where new ones replace the oldest. With `liveFoamOnly`, a list of those alive decides how much both the stages and the renderer do, through indirect dispatches and draws. With `appearance.foam` at 0, neither the stages nor the foam pass run.

## Ripples

`ripples.ts` adds the waves that are too short for the grid. Like foam, they follow the water and never push it, so they only change how it looks. Two stages run once per frame:

1. **`find-flow.wgsl`**: velocity and height of the water at its surface, for every column of the grid.
2. **`move-ripples.wgsl`**: a picture of heights with `rippleDetail` texels per cell. The flow carries it along, and it spreads by the wave equation. Three things start ripples: hulls that push water aside, eddies smaller than a cell, and drops that fall in. How strong the eddies are follows from the shear in the flow, and the drops give the momentum that they fall with. Where exactly they rise is random, because the grid cannot know it.

The picture wraps around like the grid, so nothing moves when the window does. Being carried along a little in every frame would blur it within a few of them, which is why it is sampled with Catmull-Rom. The composite pass adds the slopes to the normal, and fades them out where they get smaller than a pixel and at the edge of the window.

## Making it faster

`performance.ts` holds every option and the presets. Each one works alone, and none is needed for the water to be right.

- **Sorting** (`particle-sorter.ts`): a counting sort with a prefix sum, every few frames. Particles that are close in the water become close in memory. The order also has to keep the 64 particles of a workgroup inside the small box that `particles-to-grid.wgsl` adds up in fast memory. Those that miss it are written one by one, and a few percent of them cost as much as all the others. Sorted particles are recycled by `id`, because their place no longer tells their age.
- **Particle formats** (`particle-format.ts`): shaders go through `particlePosition` and similar functions, so they do not know whether particles take 80 or 48 bytes. The buffer holds the position and density of all particles first, then all velocities, then the rest. Stages that need only the first part read only that.
- **Step length** (`config.ts`): follows from the speed of sound, which follows from the deepest water expected.
- **Surface list** (`find-surface.wgsl`): particles with full cells on all sides are left out of the depth pass. Thickness still needs all of them, except at sea, where it is only used for spray and leaves out everything below that.
- **Smooth motion**: `FixedStepClock.ahead` is the time not simulated yet. Shaders move what they draw by velocity times that.
- **Automatic resolution** (`resolution-governor.ts`): goes back up if fewer pixels did not help. It reacts within a quarter of a second, since a splash is over soon, but not to a single long frame. Physics takes the same share of every second, so with slower frames it takes more of each one: that is how a splash that costs a little can halve the frame rate.

## The sea around the particles

With `detailArea`, `config.gridSize` is a window that moves through a larger tank (`config.worldSize`). With extensions, it can only move in blocks of cells. What is drawn follows the wanted place without steps (`drawnShare` in `window.wgsl`), a little inside of the real window.

- The grid wraps around in memory (`storedCell` in `window.wgsl`), so moving the window copies nothing. Particles that fall off the back come in at the front as still water.
- Around it, `sea.ts` solves the linear shallow water equations with one height per cell of the tank.
- **Water at rest stays at rest.** Water that comes in is never quite in balance, least of all on a slope or around a hull. It used to ripple inside a square while the sea around it was flat. Now every column knows whether something has disturbed it (`unrest`, in `sum-columns.wgsl` and `sea-columns.wgsl`): a solid that moves, water that falls in, ground that was dug away, or a wave from the column next to it. Until then `calm.wgsl` holds its velocity back, it makes no foam, and its flow and level do not count as waves. All of this is only for seas with land. Without a `seabed`, water comes in well enough balanced, and everything counts as disturbed.
- Undisturbed water is drawn as sea, like the water outside. So what one could see is the edge of the disturbance and not that of the window, and that is a wake.
- Particles cannot fill a slope exactly, so each column measures its level from where it stands at rest (`rest`). Without that, the waterline of a flat beach would move by metres when the window gets there.
- Water slips down slopes, so along a coast more or fewer particles leave the window than its new part holds, and always the same ones. They take evenly packed places in the order they come, and those that are left when it is full wait below the floor (`arrive` in `move-window.wgsl`). With places of their own, some columns got nearly twice as much water as they hold, and it burst. With places that are only even on average, every strip had the same bumps, which looked like a grid.
- When the window jumps, for example to another boat, all particles are placed afresh. Keeping those that are in both places would put too many of them in some columns and too few in others, and the water would burst.
- A floating solid in undisturbed water is carried by the buoyancy formula, as outside. The particles take over within a second once something moves (`stillness`).
- Towards the open sides of the window, the particles count less and the sea counts more (`particleShare`). The sea takes over the height and flow that the particles give up, so waves carry on. Where the window touches the tank, its side is a wall.
- At the border, both surfaces are drawn. The sea comes up through the particles while they dive under it (`DIVE` and `SINK` in the shaders), which hides where one ends.
- The two surfaces never quite meet there, and light would draw that ridge as the outline of the window. So the slopes and the light on the floor come from `seaMap` around the border (`merging.wgsl`), and turn into those of the particles further in.
- Foam moves with the sum of both, `share` of the particles and all of the sea. With the particles alone it would pile up along the edge, where they are slowed down.
- This goes one way. Waves of the sea lift and tilt the particles when drawn (`seaMap`), but the solver does not feel them.
- `squashedDepth` tells how high the particles stand under their own weight, so both surfaces meet.
- Solids are pushed by the particles inside the window and by a buoyancy formula outside it, blended at the edge.

### Swirls

A particle carries its velocity and how that changes around it (`affine`). What bends more than that is lost on every trip to the grid and back, which wears down small swirls within a second. With `keepSwirls` a particle also carries the twist of the velocity, the three terms in xy, yz and zx (`twist` in `particle-format.ts`). The terms in x², y² and z² would keep even more, but with them a deep pool never came to rest.

Compact particles store their density relative to that at rest. A half float is most exact near zero, and any error there would keep still water moving.

## Extensions

`waterOnly` on a collider means nothing to the water. It tells extensions to leave it out. `slots` in each frame says which collider is where in `colliderBuffer`, and `ahead` how far the picture runs ahead of the last substep. The first frame waits for `ready`.

An extension is a second solver on the same grid, such as the sand of webgpu-solids-physics. It runs between steps 2 and 3 of every substep. At that point the grid holds the new velocity of the water in `xyz` and its mass in `w`, and the particles have not read it yet, so whatever it writes there is what the water does. It pushes floating solids through the same reaction buffer as the water.

For drawing, it hands over an image with colors and distances, the backdrop. `composite.wgsl` treats that as part of the scene. Refraction looks up the backdrop on the screen, so unlike the floor it cannot show what is hidden behind something else. Only the first extension is drawn.

### Decisions worth knowing

- **Walls are mirrors.** A node outside the tank is its reflection inside, with the velocity through the wall reversed (`nodeAt` in `kernel.wgsl`). An earlier version clamped velocities at the walls and corrected the density next to them. That added energy, and still water boiled.
- **Density is tracked per particle.** Each particle follows its own density through the flow and drifts slowly towards the measured one. Using the measurement directly is noisy enough to keep the water moving forever. How slowly depends on how deep the water is: faster than a pressure wave gets from the surface to the floor, and it keeps deep water swinging up and down until it throws up spikes.
- **A stream is a tank without ends.** With the `stream` option, nodes past one end of the tank are the ones at the other end, and particles come back around. Water is only driven near that seam (`drive` in `update-grid.wgsl`), which also calms the wake before it reaches the front again. Everywhere else the flow is left to the solver. Solids do not loop, so keep them away from the ends.
- **Bulk viscosity.** Water here is slightly compressible, so a pool would ring like a spring. This damps only compression and leaves waves alone.
- **Floating solids live on the GPU.** Whatever momentum a solid takes from the water in `update-grid.wgsl` is handed to it as force and torque. Buoyancy is not a formula, it follows from the water pressure. `ColliderSet` uploads user changes and reads poses back a few frames later, in every frame, together with how fast each solid moves and the simulated second it was at. `poseAt` works out from that where it is in the picture that is about to be drawn. What follows a solid has to use `water.poseOf`: with the late pose, a camera at 100 km/h jumps back and forth.
- **Boats have two shapes.** The water feels a simple hull and what stands on it (`boatDistance` in `collider.wgsl`). The renderer draws a detailed one with the same outline (`boat.wgsl`), because a mast is thinner than a grid cell. Every model shares one hull outline, which a catamaran has twice and slimmer, and carries its weight low and towards the stern, where the hull is fullest, so it floats level and rights itself. A hull that hits the floor is pushed at its lowest point, which levels it out.
- **Water has a size next to solids.** Density is corrected there, because the kernel reaches into the solid. Particles stop half their spacing away from it, and every cell that a solid reaches into holds the water back. Without any of these, a solid displaces too little water and floats too low. The tests compare floating depth with Archimedes.
- **Boats are not steered, their machines are.** A propeller gives momentum to the water behind it and the boat gets the opposite. It loses grip in the air and push at speed. A fin (rudder or keel) takes the flow that crosses it. Both act on the grid, so a rudder feels the stream of the propeller, and a boat that stands still cannot turn. A propeller needs a few cells of water around it. It belongs just under the keel, because behind a moving hull there is a hollow where it draws air, and near the floor too little water reaches it. The composite pass draws the machines from the same buffer that the solver uses (`machinery.wgsl`). The weight of a hull is where its `ballast` is, and nothing else keeps it level. It has inertia as well: low weight lags behind when the boat is pushed around, so a turn does not tip it over and its engine does not lift its bow. Forces on a hull shrink when it reaches past the simulated window, but those of its machines do not, and water past the window counts as still. Otherwise a ship longer than the window could not move.
- **At most one 60 Hz frame of work per frame,** unless `realTimeFps` says otherwise. A slightly slow GPU would otherwise ask itself for more and more substeps.
- **Speed of sound.** Real water would need far smaller timesteps. We use a much slower one, which lets a deep pool compress by a few percent.

The physics tests in `tests/gpu` cover each of these.

### Vessels

A wall thinner than about two cells leaks: a grid node inside it pushes water out through the nearest face, and past the middle that is the wrong one. A `hollow` box (`containerSurface`) and a bucket (`bucketSurface`) know their inside, so most of the wall belongs to it. Water is not filled in there at the start. The water measured next to a wall includes some from its other side, so `move-foam.wgsl` measures further in before it lets a bubble live in a hold.

### Land in an endless sea

`seabed.ts` stores the height of the bottom, and how much of the swell reaches each place, in a texture that covers the map. The sea takes both from it. Particles always stand for a sea without land. Those that would be inside of it are parked below zero, and come back when the window moves on, so their number never changes (`move-window.wgsl`). The same happens to water that would come in inside of a hull or an open hold (`move-window.wgsl`). In the hold of a container, the surface of the sea is not drawn either.

An extension can write to that texture and say so with `changed`. When somebody digs a canal, the water in the window runs into it, and the rest of the sea has to follow. `measure-tide.wgsl` adds up the level along the open sides, away from walls and hulls, `plan-tide.wgsl` works out how much water is missing, and `follow-tide.wgsl` brings parked particles up there or parks some more. It only runs once an extension has called `changed`, which one with loose ground does all the time.

The tide follows the average of all those columns, smoothed over time. It once made up for each column by itself. That filled every trough of a wake, which made the next crest higher, and near a quay the window overflowed within seconds.

### Without walls

With `endless`, the tank itself travels too (`drift.ts`). Everything on the GPU still counts from the corner of the tank, so numbers stay small and 32 bit floats stay exact at any distance.

- When the window gets 16 cells away from the middle, the tank moves under it. The `shift-*.wgsl` stages subtract that from all positions, once, before the first substep.
- The grid and the sea wrap around in memory, so they are not copied. `gridOffset` and `seaOffset` say where cell 0 is stored.
- Only the CPU knows the total, `FluidSimulation.drift`. It is added when poses are read back and subtracted from the camera. Anything that takes world positions has to do the same.
- Solids have no floor or lid to hit either (`move-colliders.wgsl`), so a boat in high waves cannot run aground. What is heavier than water sinks for good.
- The particles and the sea around them are flat for the solver, and the waves of `swell` are only added when drawn. A solid would ride on them like a cork, however heavy it is. So whenever the waves below it speed up or slow down, it gets the opposite of that (`kick` in `sea-solids.wgsl`), which is its own inertia seen from the moving water. What brings it back is the water that then presses on it, and that takes longer the heavier it is. For the same reason, its drag leaves out the climb of the waves that it only passes through. The faster a hull runs, the more water it meets, and the more firmly that holds its heave and pitch (`HOLD`): with the same damping at any speed, each hop would throw a fast boat into a higher one.
- `lift` is how far the waves raise a solid, and `rise` is its change per substep. The renderer needs both to draw a boat at the exact time of the frame, like the water. Otherwise it jitters.
- Near the edge of the tank, `calming` in `sea.wgsl` ends the waves, since there is no wall to stop them.
- The surface goes on past the tank in rings of growing quads (`sea-surface.wgsl`), up to where the haze has hidden it.

`swell.ts` adds waves that nobody has to simulate, because the sea is linear and they solve it on their own. Their phase is worked out with 64 bits on the CPU, so they line up wherever the tank is.

## One image

1. **Caustics**: draw the water height from above, blur it, and compute how the surface focuses sunlight.
2. **Particle depth**: draw particles as spheres and keep the nearest depth.
3. **Smoothing**: a narrow-range filter melts the spheres into one surface. Up close, all but the last pass skip pixels, so the blur can be as wide as the particles need.
4. **Thickness**: add up how much water is behind each pixel, at half resolution.
5. **Foam**: paint foam onto the surface as soft patches with a lace texture, and spray as dots, at half resolution (`foam-pass.ts`).
6. **Composite**: rebuild the normal, then refract, reflect, absorb and add foam. The lace is cut out of the summed density here, so thin foam is threads and thick foam is solid.

`traceScene` looks for the nearest hit first and shades it once at the end. Shading inside the search nests the shadow loop in it, and the shader compiler on Windows then needs about 30 seconds instead of 11 the first time a page is opened.

**Reflections** (`reflections.wgsl`) come from two places. Solids of this engine are traced like everything else. What an extension has drawn is only known as an image with distances, so a ray is followed across the screen until it passes behind something there. What is off the screen or hidden cannot be found that way, and the sky takes its place. All rays of a pixel go through one loop around `traceScene`. The compiler on Windows copies a function to every place that calls it, and with three copies it took more than twice as long.

With `floorDepth` the floor is drawn below the one of the solver. `composite.wgsl` fills the gap with a box of still water: it has flat sides, and its depth is added to that of the particles.

The floor and colliders are not meshes. `scene.wgsl` traces them analytically, so a refracted ray sees the right part of the scene, not a shifted copy of the screen.

## Where to add things

| To add               | Change                                                                                                       |
| -------------------- | ------------------------------------------------------------------------------------------------------------ |
| A collider shape     | `collider.ts` (type, id, mass), `colliderSurface` in `collider.wgsl`, `intersectCollider` in `scene.wgsl`    |
| A machine on boats   | `Propeller` or `Fin` in `collider.ts`, `machinery.ts`, `run-machinery.wgsl`, and `machinery.wgsl` to draw it |
| A force              | `update-grid.wgsl`, with its settings in `SimulationParams`                                                  |
| An appearance option | `appearance.ts`, `FrameLayout`, then the shader that uses it                                                 |
| A render pass        | Use the helpers in `pipelines.ts`. `caustics.ts` is a complete example                                       |
| A demo               | A folder in `demos/` with an `index.html`. It is picked up automatically                                     |

## Known limits

- Floating solids bounce off the tank walls but pass through each other and through fixed solids. The boat demo pushes its buoys aside itself, in `buoy.ts`.
- Floating depth is within about a tenth of a grid cell for round solids and 10% of the height for others. Solids thinner than a few cells are unreliable.
- Only what is on screen is reconstructed, so water hidden behind other water is not refracted.
- The drops that a loose particle is drawn as up close are only in the picture. The flow around the particle pulls them apart, but where they start is made up.
- Fine spray can look streaky, because the smoothing filter runs horizontally and then vertically.
- In the sea around a `detailArea`, all waves travel at the same speed. Short ones are too fast. Those of `swell` have the right speed.
- In an `endless` sea, solids outside the tank only follow the swell, and foam that falls out of the tank is gone.

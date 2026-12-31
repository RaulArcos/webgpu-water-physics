// Floating solids at sea. Outside the window there are no particles to carry them, so there they
// follow Archimedes. In the window, `steady` ones do so too, and all others until something disturbs the
// water. Otherwise a moored boat would bob whenever the window gets to it. Everywhere, this works out how the
// waves of the sea lift and tilt them.

@group(0) @binding(0) var<uniform> params: SimulationParams;
@group(0) @binding(1) var<storage, read_write> colliders: array<Collider, MAX_COLLIDERS>;
@group(0) @binding(2) var<storage, read> heights: array<SeaHeight>;
@group(0) @binding(3) var<uniform> swells: array<SwellWave, MAX_SWELLS>;
@group(0) @binding(4) var<storage, read> beds: array<vec2f>;
@group(0) @binding(5) var<storage, read> columns: array<Column>;

// Boxes and boats are cut into this many pieces along their length and height, on both sides.
const STATIONS = 9;
const LEVELS = 8;
// Height up to which the hull of a boat is counted, relative to half the height of the boat.
const HULL_TOP = 0.35;
// Share of the speed lost per second to the water around it.
const DRAG = 2.0;
// The faster a hull runs, the more water it meets every second, and the more firmly that stops it from bouncing. This
// is the share of its heave and pitch that is lost on the way over a distance as long as it is deep.
const HOLD = 0.3;
// For the part of a hull that no particles lift, relative to the pressure of the flow. Along the hull only friction
// on its skin counts. Across it, the whole side is in the way, and shallow water has no room to get past.
const SKIN_DRAG = 0.006;
const SIDE_DRAG = 2.0;
// Unrest around a solid between which the particles take over, and seconds in which they do.
const WAKING = vec2f(0.1, 0.5);
const WAKING_SECONDS = 0.7;

fn stillnessOf(collider: Collider) -> f32 {
  // These may have water inside, which only the particles know.
  if (collider.shape == SHAPE_CONTAINER || collider.shape == SHAPE_BUCKET) {
    return 0.0;
  }
  let along = rotate(collider.rotation, vec3f(0.7 * collider.extent.x, 0.0, 0.0)).xz;
  var unrest = 0.0;
  for (var i = -1.0; i < 2.0; i += 1.0) {
    let cell = vec2i(floor(collider.center.xz + i * along));
    unrest = max(unrest, columnAt(cell, params.windowOrigin).unrest);
  }
  let still = 1.0 - smoothstep(WAKING.x, WAKING.y, unrest);
  return mix(still, collider.stillness, exp(-params.timeStep / WAKING_SECONDS));
}

fn seaAt(cell: vec2i) -> vec2f {
  let height = heights[seaIndex(cell)];
  return vec2f(height.value, height.rate);
}

// Height of the waves, and its change per substep.
fn wavesAt(position: vec2f) -> vec2f {
  let corner = floor(position - 0.5);
  let f = position - 0.5 - corner;
  let cell = vec2i(corner);
  let near = mix(seaAt(cell), seaAt(cell + vec2i(1, 0)), f.x);
  let far = mix(seaAt(cell + vec2i(0, 1)), seaAt(cell + vec2i(1, 1)), f.x);
  return mix(near, far, f.y) + beds[seaIndex(cell)].y * swellAt(position);
}

struct Lift {
  // In the mass of so much water, only for the part at sea.
  displaced: f32,
  // The same times the way to it from the middle of the solid.
  moment: vec3f,
  // Volume that no particles lift although they are there, in cells. See `steady` and `keelGap`.
  unfelt: f32,
}

// Resistance of the part of a hull that no particles lift. Each station feels its own speed, so this slows a spin as well.
fn slowedByWater(collider: Collider, unfelt: f32) -> Collider {
  let ahead = rotate(collider.rotation, vec3f(1.0, 0.0, 0.0));
  let bow = normalize(ahead.xz);
  let aside = vec2f(-bow.y, bow.x);
  let hull = 2.0 * collider.extent.x;
  let piece = hull / f32(STATIONS);
  // Of a hull as wide as this one that holds as much water.
  let depth = unfelt / (hull * 2.0 * collider.extent.z);
  let skin = piece * 2.0 * (collider.extent.z + depth);
  let below = rotate(collider.rotation, vec3f(0.0, 0.5 * collider.keelGap - collider.extent.y, 0.0));
  var push = vec3f(0.0);
  var torque = vec3f(0.0);
  for (var station = 0; station < STATIONS; station++) {
    let along = (f32(station) + 0.5) * piece - collider.extent.x;
    let arm = along * ahead + below;
    let velocity = (collider.velocity + cross(collider.angularVelocity, arm)).xz;
    // Times the speed across or along, this is the usual square of it.
    let pressure = 0.5 * params.restDensity * length(velocity);
    let resistance = pressure * vec2f(SKIN_DRAG * skin, SIDE_DRAG * piece * depth) *
      vec2f(dot(velocity, bow), dot(velocity, aside));
    let level = -resistance.x * bow - resistance.y * aside;
    let force = vec3f(level.x, 0.0, level.y);
    push += force;
    torque += cross(arm, force);
  }
  var slowed = collider;
  slowed.velocity += push * collider.inverseMass;
  slowed.angularVelocity += rotate(
    collider.rotation,
    unrotate(collider.rotation, torque) * collider.inverseInertia,
  );
  return slowed;
}

// Adds up the water that each piece of a solid pushes away, so that long and wide ones stay level.
fn liftOf(collider: Collider) -> Lift {
  let extent = collider.extent;
  if (collider.shape == SHAPE_SPHERE) {
    let bottom = collider.center.y - extent.y;
    let submerged = smoothstep(0.0, 1.0, (params.waterDepth - bottom) / (2.0 * extent.y));
    let volume = 4.18879 * extent.x * extent.y * extent.z;
    let share = max(shareAtSea(collider.center.xz, collider.radius), max(collider.steady, collider.stillness));
    return Lift(params.restDensity * volume * submerged * share, vec3f(0.0), 0.0);
  }
  let isHull = isBoat(collider.shape);
  let top = select(1.0, HULL_TOP, isHull);
  let size = vec2f(2.0 * extent.x / f32(STATIONS), (1.0 + top) * extent.y / f32(LEVELS));
  let upright = max(abs(rotate(collider.rotation, vec3f(0.0, 1.0, 0.0)).y), 0.3);
  var lift = Lift(0.0, vec3f(0.0), 0.0);
  for (var station = 0; station < STATIONS; station++) {
    for (var level = 0; level < LEVELS; level++) {
      let place = vec3f((vec2f(vec2i(station, level)) + 0.5) * size - extent.xy, 0.0);
      // Of the solid on either side: half the width of a single hull, or all of the one that is there.
      var halfWidth = extent.z;
      var aside = 0.0;
      if (isHull) {
        let section = hullSection(collider.shape, place, extent);
        aside = section.offset;
        halfWidth = section.halfWidth * saturate((section.deck - place.y) / size.y + 0.5);
      }
      // No particles press on what is below the gap.
      let unfelt = select(0.0, saturate((collider.keelGap - extent.y - place.y) / size.y + 0.5),
        collider.keelGap > 0.0);
      let water = params.restDensity * size.x * size.y * halfWidth * select(1.0, 2.0, aside > 0.0);
      for (var side = -1.0; side < 2.0; side += 2.0) {
        // At this distance from the middle, it resists a tilt as much as the whole piece does.
        let arm = rotate(collider.rotation, vec3f(place.xy, side * length(vec2f(aside, 0.57735 * halfWidth))));
        let point = collider.center + arm;
        let submerged = saturate((params.waterDepth - point.y) / (size.y * upright) + 0.5);
        let calm = max(shareAtSea(point.xz, size.x), collider.stillness);
        let share = max(calm, max(collider.steady, unfelt));
        let displaced = water * submerged * share;
        lift.displaced += displaced;
        lift.moment += displaced * arm;
        lift.unfelt += water / params.restDensity * submerged * (share - calm);
      }
    }
  }
  return lift;
}

struct Waves {
  // Their height, then their slope along x and z.
  lift: vec3f,
  // Change of that per substep for something that moves across them.
  rise: vec3f,
  // The part of it that is there because it moves.
  climb: vec3f,
}

// The waves below a solid. Those shorter than itself do not move it much.
fn wavesBelow(collider: Collider) -> Waves {
  let reach = 0.6 * collider.radius;
  let step = collider.velocity.xz;
  // To the east, west, south and north: the height, its change in place, and its change along the way.
  var sides: array<vec3f, 4>;
  for (var i = 0u; i < 4u; i++) {
    let side = select(-reach, reach, i % 2u == 0u);
    let place = collider.center.xz + select(vec2f(0.0, side), vec2f(side, 0.0), i < 2u);
    let here = wavesAt(place);
    sides[i] = vec3f(here, wavesAt(place + step).x - here.x);
  }
  let height = 0.25 * (sides[0] + sides[1] + sides[2] + sides[3]);
  let slopeX = 0.5 * (sides[0] - sides[1]) / reach;
  let slopeZ = 0.5 * (sides[2] - sides[3]) / reach;
  let climb = vec3f(height.z, slopeX.z, slopeZ.z);
  return Waves(
    vec3f(height.x, slopeX.x, slopeZ.x),
    vec3f(height.y, slopeX.y, slopeZ.y) + climb,
    climb,
  );
}

// The turn that tilts something level by the slope in a `lift`.
fn slopeTurn(lift: vec3f) -> vec3f {
  return vec3f(-lift.z, 0.0, lift.y);
}

@compute @workgroup_size(MAX_COLLIDERS)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let index = id.x;
  var collider = loadCollider(index);
  if (collider.shape == SHAPE_NONE || collider.inverseMass == 0.0) {
    colliders[index].lift = vec3f(0.0);
    colliders[index].rise = vec3f(0.0);
    colliders[index].stillness = 0.0;
    return;
  }
  collider.stillness = stillnessOf(collider);
  colliders[index].stillness = collider.stillness;
  let waves = wavesBelow(collider);

  if (collider.steady > 0.0 || collider.stillness > 0.0 || collider.keelGap > 0.0 || shareAtSea(collider.center.xz, collider.radius) > 0.0) {
    let lift = liftOf(collider);
    let volume = 8.0 * collider.extent.x * collider.extent.y * collider.extent.z;
    let wet = lift.displaced / (params.restDensity * volume) - lift.unfelt / volume;
    collider = slowedByWater(collider, lift.unfelt);
    // Close to 1 for what floats.
    let carried = min(lift.displaced * collider.inverseMass, 1.0);
    let lost = DRAG * params.timeStep * vec2f(wet, carried);
    let draught = lift.displaced / (4.0 * params.restDensity * collider.extent.x * collider.extent.z);
    let run = length(collider.velocity.xz) / max(draught, 1.0);
    let held = min(lost.y + HOLD * run * carried, 0.5);
    // A hull that goes straight through a wave does not move up or down in the water, only its waterline does.
    let through = collider.velocity + vec3f(0.0, waves.climb.x, 0.0);
    colliders[index].velocity = collider.velocity - vec3f(lost.x, held, lost.x) * through -
      params.gravity * lift.displaced * collider.inverseMass;
    let torque = unrotate(collider.rotation, cross(lift.moment, -params.gravity));
    colliders[index].angularVelocity = collider.angularVelocity -
      vec3f(held, lost.y, held) * (collider.angularVelocity + slopeTurn(waves.climb)) +
      rotate(collider.rotation, torque * collider.inverseInertia);
  }

  colliders[index].lift = waves.lift;
  colliders[index].rise = waves.rise;
  // The water here is flat, and is raised and tilted as a whole when it is drawn. Seen from there, a solid is thrown
  // the other way whenever the waves speed up. That is its inertia: it goes on as it was until the water has pushed
  // it, so a heavy hull cuts through waves that a raft would ride on.
  let kick = waves.rise - collider.rise;
  colliders[index].velocity.y -= kick.x;
  colliders[index].angularVelocity -= slopeTurn(kick);
  // Nothing has pushed it for that, so its ballast must not feel it.
  colliders[index].lastVelocity.y -= kick.x;
}

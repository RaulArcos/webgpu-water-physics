// After the window moved: particles that it left behind come in on the other side, as still water.
//
// Together they always stand for a sea without any land. Those that would be inside of it, or inside of
// a hull, are parked: they keep their place, but with the height below zero, and every other stage
// leaves them out. That way nothing has to be added or removed when a coast or a boat comes into the
// window.

@group(0) @binding(0) var<uniform> params: SimulationParams;
@group(0) @binding(1) var<storage, read_write> particles: array<ParticleRow>;
@group(0) @binding(2) var<storage, read> beds: array<vec2f>;
@group(0) @binding(3) var<storage, read> colliders: array<Collider, MAX_COLLIDERS>;
// How many have come in since the window moved. Cleared before every move.
@group(0) @binding(4) var<storage, read_write> arrivals: atomic<u32>;

// Whether a solid takes up this place. Water put there would burst out of a hull and never leave a hold.
fn isTaken(position: vec3f) -> bool {
  for (var i = 0u; i < params.colliderCount; i++) {
    let shape = colliders[i].shape;
    if (shape == SHAPE_NONE || distance(position, colliders[i].center) > colliders[i].radius) {
      continue;
    }
    if (shape == SHAPE_CONTAINER || shape == SHAPE_BUCKET) {
      let local = unrotate(colliders[i].rotation, position - colliders[i].center);
      if (all(abs(local) < colliders[i].extent)) {
        return true;
      }
    } else if (colliderSurface(loadCollider(i), position).distance < 0.0) {
      return true;
    }
  }
  return false;
}

// From 0 to 1.
fn randomFrom(position: vec3f) -> f32 {
  let bits = bitcast<vec3u>(position);
  var hash = (bits.x ^ (bits.y * 1664525u) ^ (bits.z * 22695477u)) * 747796405u;
  hash = (hash ^ (hash >> 15u)) * 2891336453u;
  return f32(hash >> 8u) / 16777216.0;
}

// The nth of many places, from 0 to 1 along each side. Any number of them in a row is spread evenly: these
// are multiples of the powers of 1 / 1.2207, the root of x^4 = x + 1.
fn homeOf(id: u32) -> vec3f {
  return vec3f(id * vec3u(3518319155u, 2882110345u, 2360945575u)) / 4294967296.0;
}

// Cells between piles of particles, in which they lie one cell apart. With every other pile half a cell higher,
// that makes four of them per cell, evenly packed.
const PILE_WIDTH = 0.5;

// The numbers below `count` in another order, in which any few of them are spread over all.
fn shuffled(index: u32, count: u32) -> u32 {
  let mask = (2u << firstLeadingBit(count)) - 1u;
  var other = index;
  loop {
    other = (other * 2654435769u + 1u) & mask;
    if (other < count) {
      return other;
    }
  }
}

struct Arrival {
  place: vec3f,
  // There is no room for it.
  isSpare: bool,
}

// Where the next one comes in. The new part of the window is a strip along z, one along x, or both.
//
// Water slips down slopes, so along a coast more or fewer of them leave the window than what the new part
// holds, and always the same ones. If they kept their places, or had fixed ones, the water would get too
// dense in some of them and burst. So they take evenly packed places in the order they come, and those that
// are left when it is full wait below the floor. Places that are only spread evenly on average are not enough:
// every new strip would have the same bumps, and the sea would look like a grid.
fn arrive() -> Arrival {
  let low = vec2f(params.windowOrigin.xz);
  let size = vec2f(params.gridSize.xz);
  let moved = vec2f(params.windowOrigin.xz - params.previousOrigin.xz);
  let width = min(abs(moved), size);
  let first = width.x * size.y;
  let area = first + width.y * (size.x - width.x);
  let count = atomicAdd(&arrivals, 1u);
  let room = u32(f32(params.particleCount) * area / (size.x * size.y));
  if (count >= room) {
    let home = homeOf(count);
    return Arrival(vec3f(low.x + home.x * size.x, home.y, low.y + home.z * size.y), true);
  }
  // Piles of particles, one after the other, with one on top of the next. So every pile starts where the
  // last one ended, and all of them hold the same water even if its depth is no whole number of particles.
  let piles = area / (PILE_WIDTH * PILE_WIDTH);
  let along = (f32(shuffled(count, room)) + 0.5) / f32(room) * piles;
  let pile = u32(along);
  let across = vec2u(round(width / PILE_WIDTH));
  let firstPiles = u32(round(first / (PILE_WIDTH * PILE_WIDTH)));
  var row = vec2u(0u);
  if (pile < firstPiles) {
    row = vec2u(pile % across.x, pile / across.x);
  } else {
    let other = pile - firstPiles;
    row = vec2u(across.x + other / across.y, other % across.y);
  }
  // Distances from the side that is new, which is on the right if the window moved to the right.
  let inside = (vec2f(row) + 0.5) * PILE_WIDTH;
  let place = low + select(inside, size - inside, moved > vec2f(0.0));
  // Rows in line would show in the reflections.
  let seed = vec3f(place, fract(along));
  let shift = 0.2 * (vec2f(randomFrom(seed.xyz), randomFrom(seed.zxy)) - 0.5);
  let raised = 0.5 * f32((row.x + row.y) % 2u) * piles / f32(room);
  return Arrival(vec3f(place.x + shift.x, fract(along + raised), place.y + shift.y), false);
}

// Whether the window went somewhere else at once, instead of following something.
fn hasJumped() -> bool {
  let moved = abs(params.windowOrigin.xz - params.previousOrigin.xz);
  return f32(max(moved.x, moved.y)) > params.edgeWidth;
}

// How dense still water is at this height, under the weight of what is above it. The same equation as
// `squashedDepth` in config.ts.
fn settledDensity(height: f32) -> f32 {
  let load = params.restDensity * max(-params.gravity.y, 0.0) / params.stiffness;
  let depth = max(params.waterDepth - height, 0.0);
  return params.restDensity * pow(1.0 + 6.0 / 7.0 * load * depth, 1.0 / 6.0);
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= params.particleCount) {
    return;
  }
  let low = vec2f(params.windowOrigin.xz);
  let size = vec2f(params.gridSize.xz);
  let position = particlePosition(id.x);
  let turns = floor((position.xz - low) / size);
  // Then nothing of what was there is worth keeping, and all of the water starts afresh.
  let isAfresh = params.hasSeabed == 1u && params.isFresh == 0u && hasJumped();
  if (all(turns == vec2f(0.0)) && !isAfresh) {
    if (params.isFresh == 1u && position.y > 0.0 && isTaken(position)) {
      placeParticle(id.x, vec3f(position.x, -position.y, position.z));
    }
    return;
  }
  var particle = loadParticle(id.x);
  var inside = particle.position.xz - turns * size;
  var height = abs(particle.position.y);
  if (params.hasSeabed == 1u) {
    var isSpare = false;
    var home = homeOf(particle.id);
    if (isAfresh) {
      inside = low + home.xz * size;
    } else {
      let arrival = arrive();
      home = arrival.place;
      inside = home.xz;
      isSpare = arrival.isSpare;
    }
    height = params.waterDepth * home.y;
    let bed = beds[seaIndex(vec2i(floor(inside)))].x;
    height = max(height, 0.01);
    // Still water lies in layers. Without the spread, land that just reaches one would remove all of it.
    let layer = pow(params.restDensity, -1.0 / 3.0);
    let spread = layer * (randomFrom(particle.position.zxy) - 0.5);
    if (isSpare || (bed > 0.0 && height + spread < bed)) {
      height = -height;
    }
  }
  if (height > 0.0 && isTaken(vec3f(inside.x, height, inside.y))) {
    height = -max(height, 0.01);
  }
  particle.position = vec3f(inside.x, height, inside.y);
  particle.velocity = vec3f(0.0);
  particle.affine = mat3x3f();
  particle.density = settledDensity(height);
  storeParticle(id.x, particle);
}

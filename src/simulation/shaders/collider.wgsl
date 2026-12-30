// Shapes of the solids. Used by the solver to push water and by the renderer to draw them.

const SHAPE_NONE = 0u;
const SHAPE_SPHERE = 1u;
const SHAPE_BOX = 2u;
const SHAPE_WORKBOAT = 3u;
const SHAPE_DINGHY = 4u;
const SHAPE_FREIGHTER = 5u;
// 6 is the track of webgpu-solids-physics, which shares these numbers.
const SHAPE_BUCKET = 7u;
const SHAPE_CONTAINER = 8u;
const SHAPE_CATAMARAN = 9u;

struct Surface {
  // Negative inside the solid.
  distance: f32,
  normal: vec3f,
}

fn rotate(rotation: vec4f, v: vec3f) -> vec3f {
  let t = 2.0 * cross(rotation.xyz, v);
  return v + rotation.w * t + cross(rotation.xyz, t);
}

fn unrotate(rotation: vec4f, v: vec3f) -> vec3f {
  return rotate(vec4f(-rotation.xyz, rotation.w), v);
}

// `rotation`, then turned by a small angle around `by`.
fn turned(rotation: vec4f, by: vec3f) -> vec4f {
  let change = vec4f(
    rotation.w * by + cross(by, rotation.xyz),
    -dot(by, rotation.xyz),
  );
  return normalize(rotation + 0.5 * change);
}

fn colliderVelocityAt(collider: Collider, point: vec3f) -> vec3f {
  return collider.velocity + cross(collider.angularVelocity, point - collider.center);
}

fn isBoat(shape: u32) -> bool {
  return (shape >= SHAPE_WORKBOAT && shape <= SHAPE_FREIGHTER) || shape == SHAPE_CATAMARAN;
}

fn boxDistance(point: vec3f, extent: vec3f) -> f32 {
  let q = abs(point) - extent;
  return length(max(q, vec3f(0.0))) + min(max(q.x, max(q.y, q.z)), 0.0);
}

// A catamaran has two hulls. Half the width of each, and how far their middles are to the sides.
const TWIN_WIDTH = 0.24;
const TWIN_OFFSET = 0.76;

// Outline of the boat's hull at one point along its length and height.
struct HullSection {
  halfWidth: f32,
  // From the middle of the boat to that of a hull. 0 for boats with a single one.
  offset: f32,
  // Height of the deck, which rises towards both ends.
  deck: f32,
}

fn hullSection(shape: u32, point: vec3f, extent: vec3f) -> HullSection {
  let isTwin = shape == SHAPE_CATAMARAN;
  let rise = clamp((point.y + extent.y) / (1.2 * extent.y), 0.0, 1.0);
  // The bow leans forward: the hull is shorter at the keel than at the deck.
  let along = point.x / (extent.x * mix(0.8, 1.0, rise));
  let bow = clamp(along, 0.0, 1.0);
  let stern = clamp(-along, 0.0, 1.0);

  let outline = 1.0 - bow * bow * mix(1.0, bow, 0.4) - 0.18 * stern * stern;
  // Round bilges in the middle, turning into a sharp V at the bow.
  let round = 1.0 - (1.0 - rise) * (1.0 - rise);
  let fullness = mix(mix(0.4, 1.0, round), mix(0.1, 1.0, rise), bow);
  return HullSection(
    extent.z * outline * fullness * select(1.0, TWIN_WIDTH, isTwin),
    select(0.0, extent.z * TWIN_OFFSET, isTwin),
    extent.y * (0.02 + 0.3 * bow * bow + 0.08 * stern * stern),
  );
}

// Metres or cells from the side of the nearest hull, negative inside of it.
fn besideHull(point: vec3f, section: HullSection) -> f32 {
  return abs(abs(point.z) - section.offset) - section.halfWidth;
}

// Roughly the distance to the hull below the height `top`. Too large where the sides slope.
fn hullDistance(point: vec3f, extent: vec3f, section: HullSection, top: f32) -> f32 {
  return max(
    besideHull(point, section),
    max(abs(point.x) - extent.x, max(point.y - top, -extent.y - point.y)),
  );
}

// The solid that the water feels: a hull with a flat deck and what stands on it. The renderer draws
// a more detailed boat with the same outline, see boat.wgsl.
fn boatDistance(shape: u32, point: vec3f, extent: vec3f) -> f32 {
  let section = hullSection(shape, point, extent);
  let hull = hullDistance(point, extent, section, section.deck);
  if (shape == SHAPE_DINGHY) {
    return hull;
  }
  if (shape == SHAPE_CATAMARAN) {
    // What holds the hulls together, high enough for the water to run through below it.
    let wing = boxDistance(
      point - extent * vec3f(-0.3, 0.1, 0.0),
      extent * vec3f(0.55, 0.14, TWIN_OFFSET),
    );
    let cockpit = boxDistance(
      point - extent * vec3f(-0.3, 0.4, 0.0),
      extent * vec3f(0.36, 0.3, 0.3),
    );
    return min(hull, min(wing, cockpit));
  }
  if (shape == SHAPE_FREIGHTER) {
    let bridge = boxDistance(
      point - extent * vec3f(-0.7, 0.45, 0.0),
      extent * vec3f(0.16, 0.5, 0.6),
    );
    let cargo = boxDistance(
      point - extent * vec3f(0.04, 0.24, 0.0),
      extent * vec3f(0.48, 0.24, 0.6),
    );
    return min(hull, min(bridge, cargo));
  }
  let cabin = boxDistance(
    point - extent * vec3f(-0.3, 0.45, 0.0),
    extent * vec3f(0.26, 0.5, 0.5),
  );
  return min(hull, cabin);
}

fn boxSurface(point: vec3f, extent: vec3f) -> Surface {
  let q = abs(point) - extent;
  let side = select(vec3f(-1.0), vec3f(1.0), point >= vec3f(0.0));
  let outside = max(q, vec3f(0.0));
  let outsideLength = length(outside);
  if (outsideLength > 0.0) {
    return Surface(outsideLength, side * outside / outsideLength);
  }
  // Inside: the nearest face is the one with the smallest penetration.
  let nearest = max(q.x, max(q.y, q.z));
  let axis = vec3f(q >= vec3f(nearest));
  return Surface(nearest, normalize(side * axis));
}

// Thickness of the walls of a bucket in cells. Anything thinner than a cell leaks.
const BUCKET_WALL = 1.5;
// Share of the wall from which water is pushed back into the bucket and not out of it.
// It has to be more than a cell, or some places have no grid node that holds the water.
const BUCKET_HOLD = 0.7;

// An open shell between two side plates. The outline, seen from the side, is in BUCKET_PROFILE.
fn bucketSurface(point: vec3f, extent: vec3f) -> Surface {
  let scale = 2.0 * extent.xy;
  let place = point.xy + extent.xy;
  var nearest = vec2f(0.0);
  var gap = 1e9;
  // Largest distance beyond any piece of the shell. Negative on the inside.
  var beyond = -1e9;
  for (var i = 0; i < 4; i++) {
    let a = BUCKET_PROFILE[i] * scale;
    let along = BUCKET_PROFILE[i + 1] * scale - a;
    let share = clamp(dot(place - a, along) / dot(along, along), 0.0, 1.0);
    let on = a + along * share;
    let distance = length(place - on);
    if (distance < gap) {
      gap = distance;
      nearest = on;
    }
    let outward = vec2f(along.y, -along.x) / length(along);
    beyond = max(beyond, dot(place - a, outward));
  }
  let tip = BUCKET_PROFILE[0] * scale;
  let mouth = BUCKET_PROFILE[4] * scale - tip;
  // Positive in front of the opening.
  let ahead = dot(place - tip, vec2f(-mouth.y, mouth.x) / length(mouth));
  let away = vec3f((place - nearest) / max(gap, 1e-6), 0.0);
  let side = vec3f(0.0, 0.0, select(-1.0, 1.0, point.z >= 0.0));
  let beside = abs(point.z) - extent.z;

  if (beside < 0.0) {
    if (beyond < 0.0) {
      // In the bucket or in front of it.
      if (ahead < 0.0 && -beside < gap) {
        return Surface(-beside, -side);
      }
      return Surface(gap, away);
    }
    if (gap < BUCKET_HOLD * BUCKET_WALL) {
      return Surface(-gap, -away);
    }
    return Surface(gap - BUCKET_WALL, away);
  }
  // Level with a side plate, or past it.
  let around = max(select(-1e9, gap - BUCKET_WALL, beyond > 0.0), ahead);
  if (around >= 0.0) {
    return Surface(
      max(around, beside - BUCKET_WALL),
      select(away, vec3f(normalize(vec2f(-mouth.y, mouth.x)), 0.0), ahead >= around),
    );
  }
  if (beside < BUCKET_HOLD * BUCKET_WALL) {
    return Surface(-beside, -side);
  }
  return Surface(beside - BUCKET_WALL, side);
}

// Thickness of the walls and the floor of a container in cells.
const CONTAINER_WALL = 2.0;
// Share of a wall from which water is pushed back into the container.
const CONTAINER_HOLD = 0.6;

// A box that is open at the top. `extent` is that of its outside.
fn containerSurface(point: vec3f, extent: vec3f) -> Surface {
  let side = select(vec3f(-1.0), vec3f(1.0), point >= vec3f(0.0));
  // How far beyond each wall and the floor, seen from the room inside.
  let past = vec3f(abs(point.xz) - (extent.xz - CONTAINER_WALL), CONTAINER_WALL - extent.y - point.y);
  let deepest = max(past.x, max(past.y, past.z));
  var inwards = vec3f(0.0, 1.0, 0.0);
  if (deepest == past.x) {
    inwards = vec3f(-side.x, 0.0, 0.0);
  } else if (deepest == past.y) {
    inwards = vec3f(0.0, 0.0, -side.z);
  }
  let isBelowRim = point.y < extent.y;
  if (deepest < 0.0) {
    // Above the rim, the walls are no longer beside it but below.
    let rise = max(point.y - extent.y, 0.0);
    return Surface(length(vec2f(deepest, rise)), inwards);
  }
  let isOutside = any(abs(point.xz) > extent.xz) || point.y < -extent.y;
  if (isBelowRim && !isOutside && deepest < CONTAINER_HOLD * CONTAINER_WALL) {
    return Surface(-deepest, inwards);
  }
  return boxSurface(point, extent);
}

fn boatSurface(shape: u32, point: vec3f, extent: vec3f) -> Surface {
  let step = vec2f(1.0, -1.0) * 0.01 * extent.y;
  let gradient = step.xyy * boatDistance(shape, point + step.xyy, extent) +
    step.yyx * boatDistance(shape, point + step.yyx, extent) +
    step.yxy * boatDistance(shape, point + step.yxy, extent) +
    step.xxx * boatDistance(shape, point + step.xxx, extent);
  // Dividing by the slope turns the rough distance into a good one near the surface.
  let slope = max(length(gradient) / (4.0 * step.x), 1e-3);
  return Surface(
    boatDistance(shape, point, extent) / max(slope, 1.0),
    normalize(gradient + vec3f(0.0, 1e-9, 0.0)),
  );
}

fn colliderSurface(collider: Collider, point: vec3f) -> Surface {
  let offset = point - collider.center;
  let fromCenter = length(offset);
  if (collider.shape == SHAPE_SPHERE) {
    return Surface(fromCenter - collider.extent.x, offset / max(fromCenter, 1e-6));
  }
  // Skip the exact shape when the point is outside the bounding sphere.
  if (fromCenter > collider.radius + 1.0) {
    return Surface(fromCenter - collider.radius, offset / fromCenter);
  }
  let local = unrotate(collider.rotation, offset);
  // The same for the box around long hulls, whose exact shape takes many steps.
  if (isBoat(collider.shape)) {
    let beyond = boxDistance(local, collider.extent);
    if (beyond > 1.0) {
      return Surface(beyond, offset / fromCenter);
    }
  }
  var surface: Surface;
  if (collider.shape == SHAPE_BOX) {
    surface = boxSurface(local, collider.extent);
  } else if (collider.shape == SHAPE_BUCKET) {
    surface = bucketSurface(local, collider.extent);
  } else if (collider.shape == SHAPE_CONTAINER) {
    surface = containerSurface(local, collider.extent);
  } else {
    surface = boatSurface(collider.shape, local, collider.extent);
    let belowGap = collider.keelGap - collider.extent.y - local.y;
    if (collider.keelGap > 0.0 && belowGap > surface.distance) {
      surface = Surface(belowGap, vec3f(0.0, -1.0, 0.0));
    }
  }
  return Surface(surface.distance, rotate(collider.rotation, surface.normal));
}

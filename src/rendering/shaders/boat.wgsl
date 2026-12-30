// The boats as they are drawn. They share their hull outline with the solver's solids in
// collider.wgsl. Details here are too fine for the water to feel.
//
// Points are relative to the boat's centre. Sizes are shares of `extent`, half the boat's size.

// The workboat's mast is the highest part, in half heights above the centre.
const BOAT_TOP = 1.9;

const PART_HULL = 0u;
const PART_DECK = 1u;
const PART_CABIN = 2u;
const PART_ROOF = 3u;
const PART_FUNNEL = 4u;
const PART_METAL = 5u;
const PART_LIFEBUOY = 6u;
const PART_BRIDGE = 7u;
const PART_CARGO = 8u;

struct BoatPart {
  distance: f32,
  part: u32,
}

struct Material {
  albedo: vec3f,
  // Share of light reflected like a mirror when looking straight at it.
  gloss: f32,
}

fn nearer(a: BoatPart, b: BoatPart) -> BoatPart {
  if (b.distance < a.distance) {
    return b;
  }
  return a;
}

fn uprightCylinder(point: vec3f, radius: f32, halfHeight: f32) -> f32 {
  return max(length(point.xz) - radius, abs(point.y) - halfHeight);
}

// The hull, open at the top down to the height `floor`.
fn hullParts(point: vec3f, extent: vec3f, section: HullSection, floor: f32) -> BoatPart {

  // The sides continue above the deck as a low wall.
  let railHeight = 0.2 * extent.y;
  let wall = 0.07 * extent.z * select(1.0, TWIN_WIDTH, section.offset > 0.0);
  let hull = hullDistance(point, extent, section, section.deck + railHeight);
  let inside = max(
    max(besideHull(point, section) + wall, abs(point.x) - extent.x + 1.5 * wall),
    floor - point.y,
  );
  var nearest = BoatPart(max(hull, -inside), PART_HULL);
  if (inside < wall * 0.5 && point.y < floor + 0.02 * extent.y) {
    nearest.part = PART_DECK;
  }
  return nearest;
}

fn boatParts(shape: u32, point: vec3f, extent: vec3f) -> BoatPart {
  let section = hullSection(shape, point, extent);
  switch shape {
    case SHAPE_DINGHY: {
      return dinghyParts(point, extent, section);
    }
    case SHAPE_FREIGHTER: {
      return freighterParts(point, extent, section);
    }
    case SHAPE_CATAMARAN: {
      return catamaranParts(point, extent, section);
    }
    default: {
      return workboatParts(point, extent, section);
    }
  }
}

// An open boat with benches and an outboard motor.
fn dinghyParts(point: vec3f, extent: vec3f, section: HullSection) -> BoatPart {
  var nearest = hullParts(point, extent, section, section.deck - 0.35 * extent.y);

  let front = boxDistance(point - extent * vec3f(0.3, 0.06, 0.0), extent * vec3f(0.07, 0.035, 1.0));
  let back = boxDistance(point - extent * vec3f(-0.3, 0.06, 0.0), extent * vec3f(0.07, 0.035, 1.0));
  let benches = max(min(front, back), abs(point.z) - section.halfWidth + 0.03 * extent.z);
  nearest = nearer(nearest, BoatPart(benches, PART_DECK));

  let motor = boxDistance(
    point - extent * vec3f(-0.89, 0.42, 0.0),
    extent * vec3f(0.07, 0.2, 0.13),
  ) - 0.03 * extent.y;
  let tiller = boxDistance(
    point - extent * vec3f(-0.7, 0.42, 0.0),
    extent * vec3f(0.14, 0.025, 0.02),
  );
  return nearer(nearest, BoatPart(min(motor, tiller), PART_METAL));
}

// Two slim hulls with a wing between them, a low cockpit and an engine on each stern.
fn catamaranParts(point: vec3f, extent: vec3f, section: HullSection) -> BoatPart {
  var nearest = hullParts(point, extent, section, section.deck);
  let wing = boxDistance(
    point - extent * vec3f(-0.3, 0.1, 0.0),
    extent * vec3f(0.55, 0.1, TWIN_OFFSET),
  );
  nearest = nearer(nearest, BoatPart(wing, PART_ROOF));
  let cockpit = boxDistance(
    point - extent * vec3f(-0.3, 0.4, 0.0),
    extent * vec3f(0.34, 0.24, 0.24),
  ) - 0.06 * extent.y;
  nearest = nearer(nearest, BoatPart(cockpit, PART_METAL));
  let motor = boxDistance(
    vec3f(point.xy, abs(point.z)) - extent * vec3f(-0.93, 0.5, TWIN_OFFSET),
    extent * vec3f(0.05, 0.28, 0.09),
  ) - 0.03 * extent.y;
  return nearer(nearest, BoatPart(motor, PART_FUNNEL));
}

const BAYS = 4;
const FIRST_BAY = -0.32;
const BAY_LENGTH = 0.24;
// Containers stacked in each bay, from stern to bow.
const BAY_TIERS = vec4f(2.0, 2.0, 1.0, 2.0);
const TIER_HEIGHT = 0.24;

// A cargo ship with its bridge at the stern and containers in front of it.
fn freighterParts(point: vec3f, extent: vec3f, section: HullSection) -> BoatPart {
  var nearest = hullParts(point, extent, section, section.deck);

  for (var bay = 0; bay < BAYS; bay++) {
    let halfHeight = 0.5 * TIER_HEIGHT * BAY_TIERS[bay];
    let center = vec3f(FIRST_BAY + BAY_LENGTH * f32(bay), halfHeight, 0.0);
    let stack = boxDistance(
      point - extent * center,
      extent * vec3f(0.47 * BAY_LENGTH, halfHeight, 0.6),
    );
    nearest = nearer(nearest, BoatPart(stack, PART_CARGO));
  }

  let bridge = boxDistance(
    point - extent * vec3f(-0.7, 0.42, 0.0),
    extent * vec3f(0.15, 0.46, 0.56),
  );
  nearest = nearer(nearest, BoatPart(bridge, PART_BRIDGE));
  // The roof reaches out to both sides, to see past the cargo.
  let roof = boxDistance(
    point - extent * vec3f(-0.69, 0.91, 0.0),
    extent * vec3f(0.17, 0.04, 0.78),
  );
  nearest = nearer(nearest, BoatPart(roof, PART_ROOF));

  let funnel = uprightCylinder(
    point - extent * vec3f(-0.76, 1.08, 0.0),
    0.15 * extent.z,
    0.2 * extent.y,
  );
  nearest = nearer(nearest, BoatPart(funnel, PART_FUNNEL));

  let mast = uprightCylinder(
    point - extent * vec3f(-0.6, 1.2, 0.0),
    0.03 * extent.y,
    0.3 * extent.y,
  );
  let radar = boxDistance(
    point - extent * vec3f(-0.6, 1.4, 0.0),
    extent * vec3f(0.01, 0.03, 0.28),
  );
  let bowMast = uprightCylinder(
    point - extent * vec3f(0.78, 0.5, 0.0),
    0.03 * extent.y,
    0.4 * extent.y,
  );
  return nearer(nearest, BoatPart(min(min(mast, radar), bowMast), PART_METAL));
}

fn workboatParts(point: vec3f, extent: vec3f, section: HullSection) -> BoatPart {
  var nearest = hullParts(point, extent, section, section.deck);

  let cabinCenter = extent * vec3f(-0.3, 0.42, 0.0);
  let cabinExtent = extent * vec3f(0.25, 0.46, 0.48);
  let cabin = boxDistance(point - cabinCenter, cabinExtent);
  nearest = nearer(nearest, BoatPart(cabin, PART_CABIN));
  let roof = boxDistance(
    point - extent * vec3f(-0.28, 0.92, 0.0),
    extent * vec3f(0.32, 0.045, 0.58),
  );
  nearest = nearer(nearest, BoatPart(roof, PART_ROOF));

  let hatch = boxDistance(point - extent * vec3f(0.32, 0.12, 0.0), extent * vec3f(0.11, 0.12, 0.26));
  nearest = nearer(nearest, BoatPart(hatch, PART_ROOF));

  let funnel = uprightCylinder(
    point - extent * vec3f(-0.68, 0.45, 0.0),
    0.2 * extent.z,
    0.42 * extent.y,
  );
  nearest = nearer(nearest, BoatPart(funnel, PART_FUNNEL));

  let mast = uprightCylinder(
    point - extent * vec3f(-0.34, 1.4, 0.0),
    0.045 * extent.y,
    0.48 * extent.y,
  );
  let yard = boxDistance(
    point - extent * vec3f(-0.34, 1.55, 0.0),
    extent * vec3f(0.012, 0.03, 0.36),
  );
  nearest = nearer(nearest, BoatPart(min(mast, yard), PART_METAL));

  // One lifebuoy on each side of the cabin.
  let ring = vec3f(point.x, point.y, abs(point.z)) - extent * vec3f(-0.44, 0.34, 0.5);
  let lifebuoy = length(vec2f(length(ring.xy) - 0.15 * extent.y, ring.z)) - 0.045 * extent.y;
  return nearer(nearest, BoatPart(lifebuoy, PART_LIFEBUOY));
}

fn boatNormal(shape: u32, point: vec3f, extent: vec3f) -> vec3f {
  let step = vec2f(1.0, -1.0) * 0.004 * extent.y;
  return normalize(
    step.xyy * boatParts(shape, point + step.xyy, extent).distance +
      step.yyx * boatParts(shape, point + step.yyx, extent).distance +
      step.yxy * boatParts(shape, point + step.yxy, extent).distance +
      step.xxx * boatParts(shape, point + step.xxx, extent).distance,
  );
}

// Walks along the ray by the distance to the surface until it gets there.
fn marchBoat(
  shape: u32,
  origin: vec3f,
  direction: vec3f,
  extent: vec3f,
  start: f32,
  end: f32,
) -> f32 {
  var distance = start;
  for (var i = 0; i < 90 && distance < end; i++) {
    let gap = boatParts(shape, origin + direction * distance, extent).distance;
    if (gap < 0.003 * extent.y) {
      return distance;
    }
    // Shorter steps, because the hull distance is too large where the sides slope.
    distance += 0.6 * gap;
  }
  return NO_HIT;
}

fn isWindow(point: vec3f, extent: vec3f) -> bool {
  let local = (point - extent * vec3f(-0.3, 0.42, 0.0)) / (extent * vec3f(0.25, 0.46, 0.48));
  if (local.y < 0.12 || local.y > 0.72) {
    return false;
  }
  let onSide = abs(local.z) > 0.97;
  let across = select(local.z * 1.5, local.x, onSide);
  let pane = abs(fract(across + 0.5) - 0.5);
  return pane < 0.4 && abs(select(local.z, local.x, onSide)) < 0.9;
}

// A band of windows right below the roof.
fn isBridgeWindow(point: vec3f, extent: vec3f) -> bool {
  let local = (point - extent * vec3f(-0.7, 0.42, 0.0)) / (extent * vec3f(0.15, 0.46, 0.56));
  if (local.y < 0.5 || local.y > 0.85) {
    return false;
  }
  let onSide = abs(local.z) > 0.97;
  let across = select(local.z * 3.0, local.x * 1.5, onSide);
  return abs(fract(across + 0.5) - 0.5) < 0.42;
}

fn containerColor(point: vec3f, extent: vec3f) -> vec3f {
  let local = point / extent;
  let along = (local.x - FIRST_BAY) / BAY_LENGTH + 0.5;
  let across = local.z / 0.4 + 1.5;
  // Just inside the faces, so a top or a side never counts as the next container.
  let up = clamp(local.y / TIER_HEIGHT, 0.0, 1.98);
  let bay = clamp(i32(floor(along)), 0, BAYS - 1);
  let tier = i32(min(up, BAY_TIERS[bay] - 0.02));
  let row = clamp(i32(floor(across)), 0, 2);

  var colors = array(
    vec3f(0.42, 0.08, 0.04),
    vec3f(0.05, 0.17, 0.30),
    vec3f(0.55, 0.30, 0.05),
    vec3f(0.09, 0.24, 0.15),
    vec3f(0.50, 0.49, 0.45),
  );
  let color = colors[(bay * 3 + row * 2 + tier * 4) % 5];
  let toSeam = min(
    abs(fract(across + 0.5) - 0.5) * 0.4 * extent.z,
    abs(fract(up + 0.5) - 0.5) * TIER_HEIGHT * extent.y,
  );
  let isSeam = toSeam < 0.012 * extent.y && up < BAY_TIERS[bay] - 0.1 && up > 0.1;
  return color * select(1.0, 0.35, isSeam);
}

fn boatMaterial(shape: u32, point: vec3f, extent: vec3f, paint: vec3f) -> Material {
  let white = vec3f(0.80, 0.79, 0.74);
  let height = point.y / extent.y;
  switch boatParts(shape, point, extent).part {
    case PART_HULL: {
      let rail = hullSection(shape, point, extent).deck / extent.y + 0.2;
      if (height > rail - 0.07) {
        return Material(vec3f(0.20, 0.11, 0.06), 0.03);
      }
      // Dark red below the waterline, then a white line, then the paint.
      if (height < -0.42) {
        return Material(vec3f(0.23, 0.035, 0.025), 0.03);
      }
      return Material(select(paint, white, height < -0.35), 0.05);
    }
    case PART_DECK: {
      let plank = abs(fract(point.z / extent.z * 7.0) - 0.5);
      return Material(vec3f(0.46, 0.29, 0.15) * select(1.0, 0.6, plank > 0.44), 0.02);
    }
    case PART_CABIN: {
      if (isWindow(point, extent)) {
        return Material(vec3f(0.02, 0.035, 0.045), 0.25);
      }
      return Material(white, 0.04);
    }
    case PART_BRIDGE: {
      if (isBridgeWindow(point, extent)) {
        return Material(vec3f(0.02, 0.035, 0.045), 0.25);
      }
      return Material(white, 0.04);
    }
    case PART_CARGO: {
      return Material(containerColor(point, extent), 0.03);
    }
    case PART_ROOF: {
      return Material(vec3f(0.42, 0.44, 0.43), 0.03);
    }
    case PART_FUNNEL: {
      let blackFrom = select(0.68, 1.16, shape == SHAPE_FREIGHTER);
      return Material(select(vec3f(0.62, 0.30, 0.03), vec3f(0.03), height > blackFrom), 0.04);
    }
    case PART_LIFEBUOY: {
      return Material(vec3f(0.80, 0.13, 0.02), 0.04);
    }
    default: {
      return Material(vec3f(0.12, 0.12, 0.12), 0.1);
    }
  }
}

// Waves too short for the grid, as heights on top of the surface of the particles.
//
// The water carries them along, and they spread by the wave equation. Three things start them: a hull that
// pushes water aside faster than the grid shows, eddies smaller than a cell, which lift and lower the
// surface where the flow shears, and drops that fall back in. Eddies and drops cannot be known one by one,
// only how strong they are.
//
// The picture wraps around like the grid, so nothing has to move when the window does.

@group(0) @binding(0) var<uniform> params: SimulationParams;
@group(0) @binding(1) var<storage, read> surfaceFlow: array<vec4f>;
@group(0) @binding(2) var<storage, read> colliders: array<Collider, MAX_COLLIDERS>;
// Height and its change per second in cells, then the slope along x and z.
@group(0) @binding(3) var before: texture_2d<f32>;
@group(0) @binding(4) var wrapping: sampler;
@group(0) @binding(5) var after: texture_storage_2d<rgba16float, write>;

// Length of the waves that are typical for it, in cells.
const WAVE_LENGTH = 1.5;
// Seconds until they are gone, mostly because longer waves in the particles tear them apart.
const LASTING_SECONDS = 1.8;
// Share of the change that spreads to the next texels per step. Takes out what is too short to draw.
const SMOOTHING = 0.06;
// The most of a texel that a wave may cross in a step.
const MOST_STABLE = 0.5;
// Cells around a hull in which it lifts the water, and how high for every cell that it moves.
const HULL_REACH = 0.8;
const HULL_LIFT = 0.35;
// Speed of small eddies for every bit of shear, and the share of the wave speed from which they lift the
// surface as fast as they turn. Weight holds it down against slower ones, by the square of their speed.
const EDDIES = 0.8;
const STRONG_EDDY = 0.2;
// Texels that an eddy covers.
const EDDY_SIZE = 3.0;
// Cells of water below the surface that a drop has to push down.
const HIT_DEPTH = 0.4;
// Steeper ones would break.
const HIGHEST = 0.2;
// Cells at the open sides of the window in which they fade out.
const FADE = 6.0;

fn flowAtCell(cell: vec2i) -> vec4f {
  let low = params.windowOrigin.xz;
  let inside = clamp(cell, low, low + vec2i(params.gridSize.xz) - 1);
  let stored = storedCell(vec3i(inside.x, 0, inside.y));
  return surfaceFlow[stored.x + params.gridSize.x * stored.z];
}

fn flowAt(position: vec2f) -> vec4f {
  let corner = floor(position - 0.5);
  let f = position - 0.5 - corner;
  let cell = vec2i(corner);
  return mix(
    mix(flowAtCell(cell), flowAtCell(cell + vec2i(1, 0)), f.x),
    mix(flowAtCell(cell + vec2i(0, 1)), flowAtCell(cell + vec2i(1, 1)), f.x),
    f.y,
  );
}

// Stays inside the window, so that waves come back from the walls of a tank.
fn sampleAt(position: vec2f) -> vec2f {
  let half = 0.5 * vec2f(params.gridSize.xz) / vec2f(textureDimensions(before));
  let low = vec2f(params.windowOrigin.xz) + half;
  let inside = clamp(position, low, low + vec2f(params.gridSize.xz) - 2.0 * half);
  let place = (inside + vec2f(params.gridOffset.xz)) / vec2f(params.gridSize.xz);
  return textureSampleLevel(before, wrapping, place, 0.0).xy;
}

// Catmull-Rom from nine samples. Straight lines between texels would flatten short waves within a few
// frames of being carried along.
fn sampleSharply(position: vec2f, texel: vec2f) -> vec2f {
  let place = position / texel;
  let middle = floor(place - 0.5) + 0.5;
  let f = place - middle;
  let w0 = f * (-0.5 + f * (1.0 - 0.5 * f));
  let w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
  let w2 = f * (0.5 + f * (2.0 - 1.5 * f));
  let w3 = f * f * (-0.5 + 0.5 * f);
  let w12 = w1 + w2;
  let places = array(middle - 1.0, middle + w2 / w12, middle + 2.0);
  let weights = array(w0, w12, w3);
  var sum = vec2f(0.0);
  for (var i = 0; i < 9; i++) {
    let x = i % 3;
    let z = i / 3;
    sum += weights[x].x * weights[z].y * sampleAt(vec2f(places[x].x, places[z].y) * texel);
  }
  return sum;
}

fn random(place: vec2i) -> f32 {
  var h = (u32(place.x) * 0x9E3779B1u) ^ (u32(place.y) * 0x85EBCA77u) ^ (params.frame * 0xC2B2AE3Du);
  h = (h ^ (h >> 15u)) * 0x2C1B3C6Du;
  h = (h ^ (h >> 12u)) * 0x297A2D39u;
  return f32((h ^ (h >> 15u)) & 0xffffu) / 32767.5 - 1.0;
}

fn eddyAt(texel: vec2f) -> f32 {
  let corner = floor(texel / EDDY_SIZE);
  let f = smoothstep(vec2f(0.0), vec2f(1.0), texel / EDDY_SIZE - corner);
  let cell = vec2i(corner);
  return mix(
    mix(random(cell), random(cell + vec2i(1, 0)), f.x),
    mix(random(cell + vec2i(0, 1)), random(cell + vec2i(1, 1)), f.x),
    f.y,
  );
}

// How far hulls lift the water next to them in this frame. Negative inside of one.
fn hullLift(point: vec3f, flow: vec3f) -> f32 {
  var lift = 0.0;
  for (var i = 0u; i < params.colliderCount; i++) {
    if (colliders[i].shape == SHAPE_NONE ||
      distance(point, colliders[i].center) > colliders[i].radius + HULL_REACH) {
      continue;
    }
    let collider = loadCollider(i);
    let hull = colliderSurface(collider, point);
    if (hull.distance < 0.0) {
      return -1.0;
    }
    let speed = dot(colliderVelocityAt(collider, point).xz - flow.xz, hull.normal.xz);
    lift += abs(speed) * max(1.0 - hull.distance / HULL_REACH, 0.0);
  }
  return HULL_LIFT * lift * f32(params.substeps);
}

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(before);
  if (any(id.xy >= size)) {
    return;
  }
  // In cells of the tank, like everything else.
  let texel = vec2f(params.gridSize.xz) / vec2f(size);
  let detail = size.x / params.gridSize.x;
  let stored = id.xy / detail;
  let cell = cellAt(cellIndex(vec3u(stored.x, 0u, stored.y))).xz;
  let place = vec2f(cell) + (vec2f(id.xy % detail) + 0.5) * texel;
  let flow = flowAt(place);
  if (flowAtCell(cell).w == 0.0 || !wasInside(cell)) {
    textureStore(after, id.xy, vec4f(0.0));
    return;
  }

  let elapsed = f32(params.substeps) * params.timeStep;
  let origin = place - flow.xz * f32(params.substeps);
  let here = sampleSharply(origin, texel);
  let west = sampleAt(origin - vec2f(texel.x, 0.0));
  let east = sampleAt(origin + vec2f(texel.x, 0.0));
  let north = sampleAt(origin - vec2f(0.0, texel.y));
  let south = sampleAt(origin + vec2f(0.0, texel.y));
  let around = 0.25 * (west + east + north + south) - here;

  // Speed of waves of that length in deep water, in cells per second.
  let gravity = -params.gravity.y / (params.timeStep * params.timeStep);
  let speed = sqrt(max(gravity, 0.0) * WAVE_LENGTH / 6.2832);
  let crossed = min(speed * elapsed / texel.x, MOST_STABLE);
  var height = here.x + SMOOTHING * around.x;
  var rate = here.y + SMOOTHING * around.y + 4.0 * crossed * crossed / elapsed * around.x;

  let shearX = flowAt(place + vec2f(1.0, 0.0)) - flowAt(place - vec2f(1.0, 0.0));
  let shearZ = flowAt(place + vec2f(0.0, 1.0)) - flowAt(place - vec2f(0.0, 1.0));
  // In cells per second.
  let eddies = EDDIES * 0.5 * length(vec4f(shearX.xz, shearZ.xz)) / params.timeStep;
  height += eddies * min(eddies / (STRONG_EDDY * speed), 1.0) * elapsed * eddyAt(vec2f(id.xy));

  // Drops give what they fall with to the water that they hit. What they push down comes up next to it, so all
  // of it together does not change the level.
  let share = eddyAt(vec2f(id.xy) + 0.5 * EDDY_SIZE);
  rate -= share * flow.y * f32(params.substeps) / params.timeStep / HIT_DEPTH;

  let lift = hullLift(vec3f(place.x, flow.w, place.y), flow.xyz);
  if (lift < 0.0) {
    textureStore(after, id.xy, vec4f(0.0));
    return;
  }
  height += lift;
  height += rate * elapsed;

  let sides = select(vec4f(FADE), sideDistances(place, params.windowOrigin), params.openSides == vec4f(1.0));
  let toEdge = min(min(sides.x, sides.y), min(sides.z, sides.w));
  let kept = exp(-elapsed / LASTING_SECONDS) * smoothstep(0.0, FADE, toEdge);
  // Of the last step, which nobody can see.
  let slope = vec2f(east.x - west.x, south.x - north.x) / (2.0 * texel);
  height = clamp(height * kept, -HIGHEST, HIGHEST);
  textureStore(after, id.xy, vec4f(height, clamp(rate * kept, -10.0, 10.0), slope));
}

// Cells that just came into the window still have the waves of those that left.
fn wasInside(cell: vec2i) -> bool {
  let place = cell - params.previousOrigin.xz;
  return all(place >= vec2i(0)) && all(place < vec2i(params.gridSize.xz));
}

// Floating solids at sea. Outside the window there are no particles to carry them, so there they
// follow Archimedes. Everywhere, this works out how the waves of the sea lift and tilt them.

@group(0) @binding(0) var<uniform> params: SimulationParams;
@group(0) @binding(1) var<storage, read_write> colliders: array<Collider, MAX_COLLIDERS>;
@group(0) @binding(2) var<storage, read> heights: array<SeaHeight>;
@group(0) @binding(3) var<uniform> swells: array<SwellWave, MAX_SWELLS>;

// Volume of a boat relative to its box, see `BOAT_FILLS` in collider.ts.
const BOAT_FULLNESS = 0.36;
// Share of the speed lost per second to the water around it.
const DRAG = 2.0;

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
  return mix(near, far, f.y) + swellAt(position);
}

fn volume(collider: Collider) -> f32 {
  let box = 8.0 * collider.extent.x * collider.extent.y * collider.extent.z;
  if (collider.shape == SHAPE_SPHERE) {
    return box * 0.5236;
  }
  return select(box, box * BOAT_FULLNESS, isBoat(collider.shape));
}

@compute @workgroup_size(MAX_COLLIDERS)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let index = id.x;
  let collider = loadCollider(index);
  if (collider.shape == SHAPE_NONE || collider.inverseMass == 0.0) {
    colliders[index].lift = vec3f(0.0);
    colliders[index].rise = vec3f(0.0);
    return;
  }

  let share = shareAtSea(collider.center.xz, collider.radius);
  if (share > 0.0) {
    let bottom = collider.center.y - collider.extent.y;
    var submerged = clamp((params.waterDepth - bottom) / (2.0 * collider.extent.y), 0.0, 1.0);
    if (collider.shape == SHAPE_SPHERE) {
      submerged = smoothstep(0.0, 1.0, submerged);
    }
    let displaced = params.restDensity * volume(collider) * submerged * share;
    let kept = 1.0 - DRAG * params.timeStep * submerged * share;
    colliders[index].velocity = kept * collider.velocity -
      params.gravity * displaced * collider.inverseMass;
    colliders[index].angularVelocity = kept * collider.angularVelocity;
  }

  // Waves shorter than the solid do not move it much.
  let reach = 0.6 * collider.radius;
  let middle = collider.center.xz;
  let east = wavesAt(middle + vec2f(reach, 0.0));
  let west = wavesAt(middle - vec2f(reach, 0.0));
  let south = wavesAt(middle + vec2f(0.0, reach));
  let north = wavesAt(middle - vec2f(0.0, reach));
  let height = 0.25 * (east + west + south + north);
  let slopeX = 0.5 * (east - west) / reach;
  let slopeZ = 0.5 * (south - north) / reach;
  colliders[index].lift = vec3f(height.x, slopeX.x, slopeZ.x);
  // It also climbs the waves that it moves across.
  let climb = dot(collider.velocity.xz, vec2f(slopeX.x, slopeZ.x));
  colliders[index].rise = vec3f(height.y + climb, slopeX.y, slopeZ.y);
}

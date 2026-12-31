// Step 3 of 4: floating solids react to the water, fall, turn and bounce off the tank, if it has walls.

@group(0) @binding(0) var<uniform> params: SimulationParams;
@group(0) @binding(1) var<storage, read_write> colliders: array<Collider, MAX_COLLIDERS>;
@group(0) @binding(2) var<storage, read_write> reactions: array<Reaction, MAX_COLLIDERS>;

const BOUNCE = 0.2;
// Share of the spin kept per substep. Removes the last bit of jitter at rest.
const SPIN_KEPT = 0.9995;
// Cells per step. A little more than the water can do: a racing boat outruns the water that it throws up.
const MAX_SPEED = 1.4;

// How hard a solid can be pushed for its ballast to feel all of it, relative to gravity. More is a crash.
const HARDEST_PUSH = 5.0;

// Weight low in the keel turns a tilted boat upright again. It also lags behind when the boat is pushed around, so
// that a turn does not tip it over and its engine does not lift its bow. The solid still turns around its centre.
fn ballastTorque(collider: Collider) -> vec3f {
  let change = collider.velocity - collider.lastVelocity;
  let most = HARDEST_PUSH * length(params.gravity);
  let felt = change * min(1.0, most / max(length(change), 1e-9));
  return cross(rotate(collider.rotation, collider.ballast), (params.gravity - felt) / collider.inverseMass);
}

// Reading also empties them for the next substep.
fn takeForce(index: u32) -> vec3f {
  return vec3f(vec3i(
    atomicExchange(&reactions[index].force[0], 0),
    atomicExchange(&reactions[index].force[1], 0),
    atomicExchange(&reactions[index].force[2], 0),
  )) / REACTION_SCALE;
}

fn takeTorque(index: u32) -> vec3f {
  return vec3f(vec3i(
    atomicExchange(&reactions[index].torque[0], 0),
    atomicExchange(&reactions[index].torque[1], 0),
    atomicExchange(&reactions[index].torque[2], 0),
  )) / REACTION_SCALE;
}

// Half the size of the axis-aligned box around the rotated solid.
fn reach(collider: Collider) -> vec3f {
  if (collider.shape == SHAPE_SPHERE) {
    return collider.extent;
  }
  let x = rotate(collider.rotation, vec3f(collider.extent.x, 0.0, 0.0));
  let y = rotate(collider.rotation, vec3f(0.0, collider.extent.y, 0.0));
  let z = rotate(collider.rotation, vec3f(0.0, 0.0, collider.extent.z));
  if (isBoat(collider.shape)) {
    // Hulls are round, without the corners of a box that would touch the floor when they tilt.
    return sqrt(x * x + y * y + z * z);
  }
  return abs(x) + abs(y) + abs(z);
}

// The floor pushes a hull up at its lowest point, so a stern that hits it is lifted and the boat levels
// out. A push in the middle would leave the boat standing on its end.
fn pushedByFloor(collider: Collider) -> Collider {
  // Around the boat's own axes, for a hull as round as `reach` says.
  let up = unrotate(collider.rotation, vec3f(0.0, 1.0, 0.0));
  let lowest = -collider.extent * collider.extent * up / length(collider.extent * up);
  let contact = collider.center + rotate(collider.rotation, lowest);
  let speed = colliderVelocityAt(collider, contact).y;
  if (speed >= 0.0) {
    return collider;
  }
  let lever = cross(lowest, up);
  let turning = lever * collider.inverseInertia;
  let momentum = -(1.0 + BOUNCE) * speed / (collider.inverseMass + dot(lever, turning));

  var pushed = collider;
  pushed.velocity.y += momentum * collider.inverseMass;
  pushed.angularVelocity += rotate(collider.rotation, turning * momentum);
  return pushed;
}

@compute @workgroup_size(MAX_COLLIDERS)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let index = id.x;
  var collider = loadCollider(index);
  if (collider.shape == SHAPE_NONE || collider.inverseMass == 0.0) {
    return;
  }
  // At the edge of the window, particles press on one side only. Take just the lift from them there,
  // and how it tilts the solid: the sea lifts the rest of it, see sea-solids.wgsl.
  let balance = saturate(1.0 - 2.0 * shareAtSea(collider.center.xz, collider.radius));
  let carried = 1.0 - max(collider.steady, collider.stillness);
  // Water at rest presses the same on all sides, also while its particles are still finding their place.
  let sideways = balance * (1.0 - collider.stillness);
  let force = takeForce(index) * vec3f(sideways, carried, sideways);
  let torque = collider.radius * takeTorque(index) * vec3f(carried, sideways, carried);

  collider.velocity += (force + collider.push) * collider.inverseMass + params.gravity;
  // The last part is the outward pull of a spin, which keeps a boat flat while it turns.
  let localSpin = unrotate(collider.rotation, collider.angularVelocity);
  let localTorque = unrotate(
    collider.rotation,
    torque + collider.twist + ballastTorque(collider),
  ) - cross(localSpin, localSpin / collider.inverseInertia);
  collider.angularVelocity += rotate(collider.rotation, localTorque * collider.inverseInertia);
  collider.angularVelocity *= SPIN_KEPT;
  // Up and down on its own, or a boat at full speed would hold on to its height.
  let ahead = min(1.0, MAX_SPEED / max(length(collider.velocity.xz), 1e-6));
  let upwards = min(1.0, MAX_SPEED / max(abs(collider.velocity.y), 1e-6));
  collider.velocity *= vec3f(ahead, upwards, ahead);

  collider.center += collider.velocity;
  collider.rotation = turned(collider.rotation, collider.angularVelocity);

  collider.lastVelocity = collider.velocity;
  // An endless sea has no bottom for solids either, so nothing floating can run aground.
  if (params.isEndless == 1) {
    storeCollider(index, collider);
    return;
  }
  let size = params.worldSize;
  let margin = min(reach(collider), 0.5 * size);
  if (isBoat(collider.shape) && collider.center.y < margin.y) {
    collider = pushedByFloor(collider);
  }
  let inside = clamp(collider.center, margin, size - margin);
  let hit = inside != collider.center;
  let inwards = (inside - collider.center) * collider.velocity > vec3f(0.0);
  collider.velocity = select(collider.velocity, -BOUNCE * collider.velocity, hit & !inwards);
  collider.center = inside;
  collider.lastVelocity = collider.velocity;

  storeCollider(index, collider);
}

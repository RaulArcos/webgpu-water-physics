// Propellers and fins of floating solids. They act on the water around them, which acts back.
//
// Nothing here knows how a boat should move. A propeller out of the water does nothing, one that starts
// to move gets less grip, and a rudder works better in the stream of the propeller in front of it.
//
// They push the solid directly. What the particles do to its hull counts for less near the edge of the
// window, see move-colliders.wgsl, but a propeller there works as well as anywhere else.

@group(0) @binding(0) var<uniform> params: SimulationParams;
@group(0) @binding(1) var<uniform> machines: array<Machine, MAX_MACHINES>;
@group(0) @binding(2) var<storage, read_write> colliders: array<Collider, MAX_COLLIDERS>;
// xyz is velocity, w is mass.
@group(0) @binding(3) var<storage, read_write> grid: array<vec4f>;

const WORKERS = 64u;
// Cells. Smaller machines still act on this much water, because the grid cannot do less.
const SMALLEST_REACH = 1.5;
const LARGEST_REACH = 4.0;
// Push for every bit of angle to the flow right at a fin, from the theory of thin wings: 2 pi. The usual
// formulas for a short fin have less, because it turns the water around it. Here the grid does that.
const FIN_LIFT = 6.28;
// How much of that it loses towards a right angle, where water no longer follows its surface.
const FIN_STALL = 2.1;

// What the workers measured: momentum and mass of the water, and the sum of weight² times mass.
var<workgroup> momenta: array<vec4f, WORKERS>;
var<workgroup> spreads: array<f32, WORKERS>;
// Change of the water's velocity in the middle of the machine.
var<workgroup> change: vec3f;

struct Reach {
  center: vec3f,
  radius: f32,
  low: vec3i,
  size: vec3i,
}

fn reachOf(machine: Machine) -> Reach {
  let center = colliders[machine.collider].center + rotate(colliders[machine.collider].rotation, machine.position);
  let radius = clamp(sqrt(machine.area / 3.1416), SMALLEST_REACH, LARGEST_REACH);
  // Nodes sit in the middle of cells.
  var low = vec3i(ceil(center - radius - 0.5));
  var high = vec3i(floor(center + radius - 0.5));
  low.y = max(low.y, 0);
  high.y = min(high.y, i32(params.gridSize.y) - 1);
  return Reach(center, radius, low, max(high - low + 1, vec3i(0)));
}

fn nodeOf(reach: Reach, item: u32) -> vec3i {
  let size = vec3u(reach.size);
  return reach.low + vec3i(vec3u(item % size.x, item / size.x % size.y, item / (size.x * size.y)));
}

// Fades out towards the edge.
fn weightOf(reach: Reach, node: vec3i) -> f32 {
  let offset = (vec3f(node) + 0.5 - reach.center) / reach.radius;
  return max(1.0 - dot(offset, offset), 0.0);
}

fn isInside(node: vec3i) -> bool {
  let cell = node.xz - params.windowOrigin.xz;
  return all(cell >= vec2i(0)) && all(cell < vec2i(params.gridSize.xz));
}

// Velocity and mass of the water at a node. A ship can be longer than the window, and past its open
// sides the sea counts as still.
fn waterAt(node: vec3i) -> vec4f {
  if (isInside(node)) {
    return grid[cellIndex(storedCell(node))];
  }
  let sides = sideDistances(vec2f(node.xz) + 0.5, params.windowOrigin);
  let isSea = any((sides < vec4f(0.0)) & (params.openSides == vec4f(1.0)));
  return vec4f(0.0, 0.0, 0.0, select(0.0, params.restDensity, isSea && f32(node.y) + 0.5 < params.waterDepth));
}

fn pushSolid(index: u32, arm: vec3f, momentum: vec3f) {
  let rotation = colliders[index].rotation;
  let turn = unrotate(rotation, cross(arm, momentum)) * colliders[index].inverseInertia;
  colliders[index].velocity += momentum * colliders[index].inverseMass;
  colliders[index].angularVelocity += rotate(rotation, turn);
}

// Momentum per substep that a propeller gives to the water behind it.
fn propellerPush(machine: Machine, axis: vec3f, flow: vec3f, density: f32) -> vec3f {
  // An engine has a certain power. The faster the water already goes through, the less push that gives.
  let forwards = sign(machine.thrust);
  let atRest = sqrt(abs(machine.thrust) / (2.0 * params.restDensity * machine.area));
  let through = max(-dot(flow, axis) * forwards, atRest);
  let grip = min(density / params.restDensity, 1.0);
  return -axis * machine.thrust * atRest / max(through, 1e-6) * grip;
}

// Momentum per substep that a fin takes out of the water that flows against it.
fn finPush(machine: Machine, normal: vec3f, flow: vec3f, density: f32) -> vec3f {
  let speed = length(flow);
  let across = dot(flow, normal);
  let steepness = abs(across) / max(speed, 1e-6);
  let lift = FIN_LIFT / (1.0 + FIN_STALL * steepness);
  return -normal * 0.5 * density * machine.area * lift * speed * across;
}

// Works out what one machine does, from what all workers found.
fn act(machine: Machine, reach: Reach, total: f32) -> vec3f {
  var measured = vec4f(0.0);
  var spread = 0.0;
  for (var i = 0u; i < WORKERS; i++) {
    measured += momenta[i];
    spread += spreads[i];
  }
  if (measured.w <= 0.0) {
    return vec3f(0.0);
  }
  let index = machine.collider;
  let axis = rotate(colliders[index].rotation, machine.direction);
  let arm = reach.center - colliders[index].center;
  let speed = colliders[index].velocity + cross(colliders[index].angularVelocity, arm);
  let flow = measured.xyz / measured.w - speed;
  let density = measured.w / total;

  if (machine.kind == PROPELLER) {
    let push = propellerPush(machine, axis, flow, density);
    pushSolid(index, arm, -push);
    return push / measured.w;
  }
  var push = finPush(machine, axis, flow, density);
  // Never more than what stops the flow through the fin. That could make it swing back and forth.
  let water = measured.w * measured.w / spread;
  let lever = unrotate(colliders[index].rotation, cross(arm, axis));
  let solid = colliders[index].inverseMass + dot(lever, lever * colliders[index].inverseInertia);
  let most = abs(dot(flow, axis)) / (1.0 / water + solid);
  push *= min(1.0, most / max(length(push), 1e-9));
  pushSolid(index, arm, -push);
  return push / measured.w;
}

@compute @workgroup_size(WORKERS)
fn main(@builtin(local_invocation_index) worker: u32) {
  for (var i = 0u; i < params.machineCount; i++) {
    let machine = machines[i];
    let reach = reachOf(machine);
    let count = u32(reach.size.x * reach.size.y * reach.size.z);

    var momentum = vec4f(0.0);
    var spread = 0.0;
    for (var item = worker; item < count; item += WORKERS) {
      let node = nodeOf(reach, item);
      let weight = weightOf(reach, node);
      let value = waterAt(node);
      momentum += weight * value.w * vec4f(value.xyz, 1.0);
      spread += weight * weight * value.w;
    }
    momenta[worker] = momentum;
    spreads[worker] = spread;
    workgroupBarrier();

    if (worker == 0u) {
      // Sum of all weights, for whole cells.
      let total = 8.0 / 15.0 * 3.1416 * pow(reach.radius, 3.0);
      change = act(machine, reach, total);
    }
    let push = workgroupUniformLoad(&change);

    for (var item = worker; item < count; item += WORKERS) {
      let node = nodeOf(reach, item);
      if (!isInside(node)) {
        continue;
      }
      let index = cellIndex(storedCell(node));
      let value = grid[index];
      if (value.w > 0.0) {
        grid[index] = vec4f(value.xyz + push * weightOf(reach, node), value.w);
      }
    }
    // The next machine may be in the same water.
    storageBarrier();
  }
}

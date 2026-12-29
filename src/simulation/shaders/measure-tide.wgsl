// Adds up the level of the particles along the open sides of the window, away from everything that
// would disturb it.

@group(0) @binding(0) var<uniform> params: SimulationParams;
@group(0) @binding(1) var<storage, read> columns: array<Column>;
@group(0) @binding(2) var<storage, read> beds: array<vec2f>;
@group(0) @binding(3) var<storage, read> colliders: array<Collider, MAX_COLLIDERS>;
@group(0) @binding(4) var<storage, read_write> tide: Tide;
// 1 for each column where the tide comes in and goes out.
@group(0) @binding(5) var<storage, read_write> inlets: array<u32>;

// In cells. Less water than this is a beach, where the level says little.
const DEEP_ENOUGH = 1.5;
// Cells. Closer to a wall or a hull, the level says how much room there is and not how much water.
const ROOM = 3;

fn isOpenWater(cell: vec2i) -> bool {
  for (var i = 0; i < (2 * ROOM + 1) * (2 * ROOM + 1); i++) {
    let other = cell + vec2i(i % (2 * ROOM + 1), i / (2 * ROOM + 1)) - ROOM;
    if (params.waterDepth - beds[seaIndex(other)].x <= DEEP_ENOUGH) {
      return false;
    }
  }
  let place = vec2f(cell) + 0.5;
  for (var i = 0u; i < MAX_COLLIDERS; i++) {
    if (colliders[i].shape != SHAPE_NONE &&
      distance(place, colliders[i].center.xz) < colliders[i].radius + f32(ROOM)) {
      return false;
    }
  }
  return true;
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= arrayLength(&columns)) {
    return;
  }
  let stored = vec3u(id.x % params.gridSize.x, 0u, id.x / params.gridSize.x);
  let cell = cellAt(cellIndex(stored)).xz;
  let sides = sideDistances(vec2f(cell) + 0.5, params.windowOrigin);
  let open = select(vec4f(1e6), sides, params.openSides == vec4f(1.0));
  let toEdge = min(min(open.x, open.y), min(open.z, open.w));
  let isInlet = toEdge < params.edgeWidth && isOpenWater(cell);
  inlets[id.x] = u32(isInlet);
  if (isInlet) {
    atomicAdd(&tide.sum, i32(round((columns[id.x].height + columns[id.x].rest) * TIDE_SCALE)));
    atomicAdd(&tide.columns, 1);
  }
}

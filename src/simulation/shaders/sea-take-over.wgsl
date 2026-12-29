// After the window moved: the sea takes over the water that particles gave up, and hands back what
// they now have a larger share of. The sum stays the same everywhere.

@group(0) @binding(0) var<uniform> params: SimulationParams;
@group(0) @binding(1) var<storage, read> columns: array<Column>;
@group(0) @binding(2) var<storage, read_write> heights: array<SeaHeight>;
@group(0) @binding(3) var<storage, read_write> flows: array<vec2f>;
@group(0) @binding(4) var<storage, read> beds: array<vec2f>;

// Height and flow that change hands in a cell.
fn takenOver(cell: vec2i) -> vec3f {
  if (!isInWindow(cell, params.previousOrigin) || depthOver(beds[seaIndex(cell)], vec2f(0.0)) == 0.0) {
    return vec3f(0.0);
  }
  let column = columnAt(cell, params.previousOrigin);
  let share = cellShare(cell, params.previousOrigin, params.previousOpenSides) -
    cellShare(cell, params.windowOrigin, params.openSides);
  return share * vec3f(column.height, column.flowX, column.flowZ);
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= arrayLength(&heights)) {
    return;
  }
  let cell = seaCell(id.x);
  let here = takenOver(cell);
  heights[id.x].value += here.x;
  let flow = 0.5 * vec2f(
    here.y + takenOver(cell - vec2i(1, 0)).y,
    here.z + takenOver(cell - vec2i(0, 1)).z,
  );
  flows[id.x] += select(flow, vec2f(0.0), cell == vec2i(0));
}

// Measures the height and flow of the particles in every column of the window, with a small blur.

@group(0) @binding(0) var<uniform> params: SimulationParams;
@group(0) @binding(1) var<storage, read> grid: array<vec4f>;
@group(0) @binding(2) var<storage, read_write> columns: array<Column>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= arrayLength(&columns)) {
    return;
  }
  let size = params.gridSize;
  let stored = vec3u(id.x % size.x, 0u, id.x / size.x);
  let low = params.windowOrigin.xz;
  let cell = cellAt(cellIndex(stored)).xz;
  var momentum = vec2f(0.0);
  var mass = 0.0;
  var area = 0.0;
  for (var z = -1; z <= 1; z++) {
    for (var x = -1; x <= 1; x++) {
      let neighbor = cell + vec2i(x, z);
      if (!isInWindow(neighbor, params.windowOrigin)) {
        continue;
      }
      let weight = f32((2 - abs(x)) * (2 - abs(z)));
      area += weight;
      for (var y = 0; y < i32(size.y); y++) {
        let value = grid[cellIndex(storedCell(vec3i(neighbor.x, y, neighbor.y)))];
        momentum += weight * value.w * value.xz;
        mass += weight * value.w;
      }
    }
  }
  let flow = momentum / max(mass, 1e-6);
  columns[id.x].height = mass / (area * params.restDensity) - params.unsquashedDepth;
  columns[id.x].flowX = flow.x;
  columns[id.x].flowZ = flow.y;
}

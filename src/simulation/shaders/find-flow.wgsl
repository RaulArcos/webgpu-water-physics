// Velocity and height of the water at its surface, for every column of the grid.

@group(0) @binding(0) var<uniform> params: SimulationParams;
@group(0) @binding(1) var<storage, read> grid: array<vec4f>;
// x and z are velocity. y is what falls onto the surface: the square of its speed times the share
// of a cell that is full of it, which is the momentum that it brings. w is the height in cells above the floor of the tank, or 0 without water.
@group(0) @binding(2) var<storage, read_write> surfaceFlow: array<vec4f>;

// Cells above the surface in which falling water counts. What is right above it is part of the surface.
const FALLING = vec2u(1u, 3u);
// Cells that it has to fall at least. Still water never quite stands still.
const LEAST_FALL = 1.0;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= arrayLength(&surfaceFlow)) {
    return;
  }
  let size = params.gridSize;
  let column = vec2u(id.x % size.x, id.x / size.x);
  var found = vec4f(0.0);
  for (var i = 1u; i <= size.y; i++) {
    let y = size.y - i;
    let value = grid[cellIndex(vec3u(column.x, y, column.y))];
    // Less than half full is spray.
    if (value.w > 0.5 * params.restDensity) {
      var falling = 0.0;
      for (var above = y + FALLING.x; above <= min(y + FALLING.y, size.y - 1u); above++) {
        let spray = grid[cellIndex(vec3u(column.x, above, column.y))];
        let speed = max(-spray.y, 0.0);
        let real = max(speed * speed + 2.0 * LEAST_FALL * params.gravity.y, 0.0);
        falling = max(falling, real * spray.w / params.restDensity);
      }
      found = vec4f(value.x, falling, value.z, f32(y) + 0.5);
      break;
    }
  }
  surfaceFlow[id.x] = found;
}

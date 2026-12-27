// The sea outside the window of the particles, as one quad per cell. More quads along the walls of
// the tank close its sides.

@group(0) @binding(0) var<uniform> frame: Frame;
@group(0) @binding(1) var seaMap: texture_2d<f32>;
@group(0) @binding(2) var seaSampler: sampler;

// 1 to look straight down, for the caustics.
override fromAbove = false;

// The surface of the particles is never quite smooth. Without the same grain, the sea would look like
// glass next to it. In cells.
const GRAIN = 0.35;

fn grain(point: vec2u) -> f32 {
  let hash = (point.x * 1664525u + 1013904223u) ^ (point.y * 22695477u + 1u);
  let mixed = (hash ^ (hash >> 15u)) * 747796405u;
  return GRAIN * (f32(mixed >> 16u) / 65535.0 - 0.5);
}

// The smoothed surface of the particles is a little below the water they stand for. In cells.
const SURFACE_OFFSET = -0.2;

struct SeaVertex {
  @builtin(position) clip: vec4f,
  // Distance from the camera, or height above the floor from above.
  @location(0) value: f32,
}

// Which corner of the grid this vertex is at, and whether it is at the bottom of a side.
struct Corner {
  cell: vec2u,
  point: vec2u,
  isBottom: bool,
}

fn cornerOf(vertex: u32, instance: u32, size: vec2u) -> Corner {
  let corner = vec2u(vertex & 1u, vertex >> 1u);
  let cells = size.x * size.y;
  if (instance < cells) {
    let cell = vec2u(instance % size.x, instance / size.x);
    return Corner(cell, cell + corner, false);
  }
  var along = instance - cells;
  let isBottom = corner.y == 1u;
  if (along < 2u * size.x) {
    let isFar = along >= size.x;
    let x = along % size.x;
    let z = select(0u, size.y - 1u, isFar);
    return Corner(vec2u(x, z), vec2u(x + corner.x, z + u32(isFar)), isBottom);
  }
  along -= 2u * size.x;
  let isFar = along >= size.y;
  let z = along % size.y;
  let x = select(0u, size.x - 1u, isFar);
  return Corner(vec2u(x, z), vec2u(x + u32(isFar), z + corner.x), isBottom);
}

@vertex
fn vertexMain(
  @builtin(vertex_index) vertex: u32,
  @builtin(instance_index) instance: u32,
) -> SeaVertex {
  let size = textureDimensions(seaMap);
  let corner = cornerOf(vertex, instance, size);
  let low = frame.tankMin.xz + (vec2f(corner.cell) + 0.5) * frame.cellSize;
  // Overlaps the particles by a cell, so that no gap shows.
  let hasParticles = all(low > frame.windowMin + frame.cellSize) &&
    all(low < frame.windowMax - frame.cellSize);
  if (hasParticles) {
    // Outside the view, so nothing is drawn.
    return SeaVertex(vec4f(2.0, 2.0, 2.0, 1.0), 0.0);
  }

  let uv = vec2f(corner.point) / vec2f(size);
  let sea = textureSampleLevel(seaMap, seaSampler, uv, 0.0);
  let waves = sea.g + sea.b * frame.ahead + grain(corner.point) + SURFACE_OFFSET;
  let height = frame.seaDepth + waves * frame.cellSize;
  if (fromAbove) {
    // Higher water is nearer, like for particles.
    let depth = clamp(1.0 - height / (frame.tankMax.y - frame.tankMin.y), 0.0, 1.0);
    return SeaVertex(vec4f(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, depth, 1.0), height);
  }
  let xz = frame.tankMin.xz + uv * (frame.tankMax.xz - frame.tankMin.xz);
  let y = frame.tankMin.y + select(height, 0.0, corner.isBottom);
  let view = frame.view * vec4f(xz.x, y, xz.y, 1.0);
  return SeaVertex(frame.projection * view, -view.z);
}

@fragment
fn fragmentMain(in: SeaVertex) -> @location(0) f32 {
  return in.value;
}

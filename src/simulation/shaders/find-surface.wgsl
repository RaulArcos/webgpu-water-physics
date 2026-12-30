// Lists the particles that can be seen: those without full cells all around them.

@group(0) @binding(0) var<uniform> params: SimulationParams;
@group(0) @binding(1) var<storage, read> particles: array<ParticleRow>;
@group(0) @binding(2) var<storage, read> grid: array<vec4f>;
@group(0) @binding(3) var<storage, read_write> surface: SurfaceList;
struct Viewer {
  // In cells, like the particles.
  position: vec3f,
  // Cells from it up to which loose particles are drawn in pieces. 0 is never.
  reach: f32,
}
@group(0) @binding(4) var<uniform> viewer: Viewer;

// Share of full water from which a cell hides what is behind it.
const FULL = 0.75;

// Share of the density at rest between which a particle counts as loose. Others melt into one surface.
const LOOSE = vec2f(0.75, 1.0);

const SIDES = array(
  vec3i(0, 1, 0),
  vec3i(1, 0, 0),
  vec3i(-1, 0, 0),
  vec3i(0, 0, 1),
  vec3i(0, 0, -1),
  vec3i(0, -1, 0),
);

// How much water is in a cell, as a share of what fits in.
fn fullness(cell: vec3i) -> f32 {
  // Nobody looks up through the floor.
  if (cell.y < 0) {
    return 1.0;
  }
  let inside = cell - params.windowOrigin;
  if (any(inside < vec3i(0)) || any(inside >= vec3i(params.gridSize))) {
    return 0.0;
  }
  return grid[cellIndex(storedCell(cell))].w / params.restDensity;
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= params.particleCount || isParked(id.x)) {
    return;
  }
  let cell = vec3i(particlePosition(id.x));
  var emptiest = 1.0;
  var fullest = fullness(cell);
  var sides = SIDES;
  for (var i = 0; i < 6; i++) {
    let full = fullness(cell + sides[i]);
    emptiest = min(emptiest, full);
    fullest = max(fullest, full);
  }
  if (emptiest > FULL) {
    return;
  }
  // Its own density follows slowly, so what is thrown up would count as packed for a while. In that case the
  // cells around it tell.
  let density = min(particleDensity(id.x) / params.restDensity, fullest);
  let looseness = 1.0 - smoothstep(LOOSE.x, LOOSE.y, density);
  let away = distance(particlePosition(id.x), viewer.position);
  let share = splitShare(looseness, away, viewer.reach);
  if (share > 0.0 && atomicAdd(&surface.splitCount, 1u) < MOST_SPLIT) {
    let first = atomicAdd(&surface.count, PIECES);
    for (var i = 0u; i < PIECES; i++) {
      surface.particles[first + i] = pieceEntry(id.x, i, looseness);
    }
    return;
  }
  surface.particles[atomicAdd(&surface.count, 1u)] = id.x;
}

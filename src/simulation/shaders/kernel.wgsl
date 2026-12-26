// Quadratic B-spline kernel over the 3x3x3 nodes around a particle. Nodes sit at cell centres.

struct Kernel {
  // Lowest of the 27 nodes.
  base: vec3i,
  // From the particle's cell centre to the particle.
  fraction: vec3f,
  weights: array<vec3f, 3>,
}

fn kernelAt(position: vec3f) -> Kernel {
  let cell = floor(position);
  let f = position - cell - 0.5;
  return Kernel(
    vec3i(cell) - 1,
    f,
    array(0.5 * (0.5 - f) * (0.5 - f), 0.75 - f * f, 0.5 * (0.5 + f) * (0.5 + f)),
  );
}

struct Node {
  index: u32,
  // Multiply velocities by this when writing to or reading from the node.
  mirror: vec3f,
}

// Tank walls are mirrors: a node outside the grid stands for its reflection inside, with the
// velocity through the wall reversed. Flow through the wall cancels out exactly, and water next to
// it sees the density it would see in the open. A looped tank has no walls along x, so nodes past
// one end are the ones at the other end.
fn nodeAt(requested: vec3i) -> Node {
  let size = vec3i(params.gridSize);
  var cell = requested;
  if (params.isLooped == 1) {
    cell.x = (cell.x + size.x) % size.x;
  }
  let below = cell < vec3i(0);
  let above = cell >= size;
  let inside = vec3u(select(select(cell, -1 - cell, below), 2 * size - 1 - cell, above));
  return Node(
    inside.x + params.gridSize.x * (inside.y + params.gridSize.y * inside.z),
    select(vec3f(1.0), vec3f(-1.0), below | above),
  );
}

// Sorts into rows along x that are half a cell high and wide. Neighbours in memory are then close
// together, but rarely in the same cell. With whole cells, particles that are processed side by side
// all add to the same nodes and wait for each other, which costs more than it saves.
fn sortKey(position: vec3f) -> u32 {
  let cell = vec3i(floor(position));
  let half = vec2u(fract(position.yz) * 2.0);
  let stored = storedCell(cell);
  let row = 2u * stored.yz + half;
  return stored.x + params.gridSize.x * (row.x + 2u * params.gridSize.y * row.y);
}

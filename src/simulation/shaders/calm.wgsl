// Water at rest stays at rest until something disturbs it.
//
// Water that comes into the window is never quite in balance, least of all on a slope or around a hull,
// and would ripple for a long time while the sea around the window is flat. So it is held back until a
// wave or a solid gets there, see `unrest` in sum-columns.wgsl.
//
// Without any land, water comes in well enough balanced. Then all of it counts as disturbed.

@group(0) @binding(5) var<storage, read> columns: array<Column>;

// Share of the velocity that still water loses per substep.
const HOLD = 0.06;

// How disturbed the water is there, 0 to 1.
fn unrestAt(cell: vec2i) -> f32 {
  if (params.hasSeabed == 0u) {
    return 1.0;
  }
  // What is stored for a column that just came in is about the one that left.
  if (!isInWindow(cell, params.previousOrigin)) {
    return 0.0;
  }
  return columns[columnIndex(cell)].unrest;
}

fn holdBack(cell: vec3i) -> f32 {
  // Leaves out spray, which has to fall.
  if (f32(cell.y) > params.waterDepth + 1.0) {
    return 0.0;
  }
  let still = 1.0 - unrestAt(cell.xz);
  return HOLD * still * still;
}

// Reads what sea-columns.wgsl measured.
fn columnAt(cell: vec2i, origin: vec3i) -> Column {
  if (!isInWindow(cell, origin)) {
    return Column(0.0, 0.0, 0.0);
  }
  let index = columnIndex(cell);
  return Column(columns[index].height, columns[index].flowX, columns[index].flowZ);
}

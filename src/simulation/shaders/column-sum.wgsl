// What sum-columns.wgsl hands to sea-columns.wgsl.
struct ColumnSum {
  // Along x and z.
  momentum: vec2f,
  mass: f32,
  // How much mass there would be in still water, in cells.
  still: f32,
  unrest: f32,
  // `UNKNOWN` for a column that just came into the window, or where a solid is in the way.
  rest: f32,
}

const UNKNOWN = 1e6;

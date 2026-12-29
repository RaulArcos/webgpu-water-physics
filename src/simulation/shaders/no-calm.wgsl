// Without a sea there is no window that water could come into, see calm.wgsl.
fn unrestAt(cell: vec2i) -> f32 {
  return 1.0;
}

fn holdBack(cell: vec3i) -> f32 {
  return 0.0;
}

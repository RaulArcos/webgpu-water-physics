// Waves that cross the whole sea. They are an exact solution on their own, so they are simply added to
// whatever the sea and the particles do. Needs `swells`.

// Cells above the water at rest, and the change per substep. `position` is in cells.
fn swellAt(position: vec2f) -> vec2f {
  var sum = vec2f(0.0);
  for (var i = 0u; i < MAX_SWELLS; i++) {
    let amplitude = swells[i].amplitude;
    if (amplitude == 0.0) {
      continue;
    }
    let angle = dot(swells[i].slope, position) + swells[i].phase;
    let steepness = swells[i].steepness;
    // The second term makes crests sharper than troughs (Stokes, 1847).
    sum += amplitude * vec2f(
      cos(angle) + 0.5 * steepness * cos(2.0 * angle),
      swells[i].frequency * (sin(angle) + steepness * sin(2.0 * angle)),
    );
  }
  return sum;
}

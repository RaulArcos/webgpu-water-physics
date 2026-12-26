// Adds up how much water (red) and foam (green) lies behind each pixel, in metres.

@fragment
fn fragmentMain(in: QuadVertex) -> @location(0) vec4f {
  // Dividing by the scale cubed keeps the volume of each sphere the same.
  let volumeScale = frame.thicknessScale / (radiusScale * radiusScale * radiusScale);
  let depth = 2.0 * sphereHeight(in.corner) * in.radius * volumeScale;
  return vec4f(depth, depth * in.foam, 0.0, 0.0);
}

// Melts the separate spheres into one surface.
//
// Narrow-range filter (Truong and Yuksel, 2018): a Gaussian blur of the depth that ignores samples
// far in front of the surface and clamps those behind it, so silhouettes stay sharp.

@group(0) @binding(0) var<uniform> frame: Frame;
@group(0) @binding(1) var source: texture_2d<f32>;

// Set per pipeline: (1, 0) for the horizontal pass, (0, 1) for the vertical one.
override directionX: i32;
override directionY: i32;
// Skips pixels where the blur is wide. Good enough for all but the last pass, which evens out what that leaves.
override isQuick: bool;

// Wide enough for particles right in front of the camera.
const MAX_RADIUS_PIXELS = 120.0;
// On each side.
const MOST_QUICK_SAMPLES = 12.0;
const MOST_SAMPLES = 24.0;
// In particle radii.
const BLUR_RADIUS = 3.0;
const DEPTH_RANGE = 4.0;
const CLAMP_OFFSET = 1.0;
// Steepest surface to smooth, as depth over screen distance. Pairs steeper than this are separate
// droplets that happen to overlap on screen.
const MAX_SLOPE = 4.0;

@fragment
fn fragmentMain(@builtin(position) pixel: vec4f) -> @location(0) f32 {
  let center = vec2i(pixel.xy);
  let depth = textureLoad(source, center, 0).x;
  if (depth == 0.0) {
    return 0.0;
  }

  let size = vec2i(textureDimensions(source));
  let pixelsPerMetre = 0.5 * f32(size.y) * frame.projection[1].y / depth;
  let blurPixels = BLUR_RADIUS * frame.particleRadius * pixelsPerMetre;
  let radius = clamp(blurPixels, 1.0, MAX_RADIUS_PIXELS);
  // Particles far away are only a few pixels wide and need all of them.
  let skips = isQuick && radius >= 8.0;
  let samples = min(floor(radius), select(MOST_SAMPLES, MOST_QUICK_SAMPLES, skips));
  let stride = select(1.0, radius / samples, skips);
  let reach = samples * stride;
  let falloff = 2.0 / (reach * reach);
  let range = DEPTH_RANGE * frame.particleRadius;

  var total = depth;
  var totalWeight = 1.0;
  for (var i = 1; i <= i32(samples); i++) {
    let away = round(f32(i) * stride);
    let offset = vec2i(directionX, directionY) * i32(away);
    let gaussian = exp(-away * away * falloff);
    // Samples count in opposite pairs. On a slope their average equals the centre, so only real
    // bumps and edges trigger the range checks below.
    let a = center - offset;
    let b = center + offset;
    if (any(a < vec2i(0)) || any(b >= size)) {
      break;
    }
    let depthA = textureLoad(source, a, 0).x;
    let depthB = textureLoad(source, b, 0).x;
    if (depthA == 0.0 || depthB == 0.0) {
      break;
    }
    let maxDifference = MAX_SLOPE * 2.0 * away / pixelsPerMetre + frame.particleRadius;
    let average = 0.5 * (depthA + depthB);
    if (average < depth - range || abs(depthA - depthB) > maxDifference) {
      continue;
    }
    total += 2.0 * gaussian * min(average, depth + CLAMP_OFFSET * frame.particleRadius);
    totalWeight += 2.0 * gaussian;
  }
  return total / totalWeight;
}

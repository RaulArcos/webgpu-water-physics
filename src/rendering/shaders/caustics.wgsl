// How much the water surface concentrates sunlight on the floor below it.
//
// A ray entering at x lands near x + bend * height * gradient(height). Light is conserved, so the
// brightness is one over the determinant of that mapping's Jacobian.

@group(0) @binding(0) var<uniform> frame: Frame;
@group(0) @binding(1) var heights: texture_2d<f32>;

// 1 - 1 / 1.333, the share of the surface slope that a refracted ray turns by.
const BEND = 0.25;
// Pixels between samples. Wider ignores more of the remaining particle noise.
const STEP = 2;
const MAX_BRIGHTNESS = 3.5;

fn heightAt(pixel: vec2i, fallback: f32) -> f32 {
  let last = vec2i(textureDimensions(heights)) - 1;
  let height = textureLoad(heights, clamp(pixel, vec2i(0), last), 0).x;
  return select(fallback, height, height > 0.0);
}

// Red is the brightness, green the height of the water.
@fragment
fn fragmentMain(@builtin(position) position: vec4f) -> @location(0) vec4f {
  let pixel = vec2i(position.xy);
  let height = heightAt(pixel, 0.0);
  if (height == 0.0) {
    return vec4f(1.0, 0.0, 0.0, 0.0);
  }

  let x = vec2i(STEP, 0);
  let y = vec2i(0, STEP);
  let texel = (frame.tankMax.xz - frame.tankMin.xz) / vec2f(textureDimensions(heights));
  let spacing = texel * f32(STEP);
  let xx = heightAt(pixel + x, height) + heightAt(pixel - x, height) - 2.0 * height;
  let yy = heightAt(pixel + y, height) + heightAt(pixel - y, height) - 2.0 * height;
  let xy = heightAt(pixel + x + y, height) + heightAt(pixel - x - y, height) -
    heightAt(pixel + x - y, height) - heightAt(pixel - x + y, height);

  let reach = BEND * height;
  let jacobian = mat2x2f(
    1.0 + reach * xx / (spacing.x * spacing.x),
    reach * xy / (4.0 * spacing.x * spacing.y),
    reach * xy / (4.0 * spacing.x * spacing.y),
    1.0 + reach * yy / (spacing.y * spacing.y),
  );
  let brightness = 1.0 / max(abs(determinant(jacobian)), 1.0 / MAX_BRIGHTNESS);
  return vec4f(brightness, height, 0.0, 0.0);
}

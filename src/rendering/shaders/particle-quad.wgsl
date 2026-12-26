// Draws each particle as a camera-facing quad that the fragment stage treats as a sphere.

@group(0) @binding(0) var<uniform> frame: Frame;
@group(0) @binding(1) var<storage, read> particles: array<Particle>;

struct QuadVertex {
  @builtin(position) clip: vec4f,
  // -1 to 1 across the quad.
  @location(0) corner: vec2f,
  @location(1) viewCenter: vec3f,
  @location(2) @interpolate(flat) foam: f32,
  @location(3) @interpolate(flat) radius: f32,
}

// Loose droplets are drawn smaller than particles that are part of a body of water.
const DROPLET_SCALE = 0.45;

// The thickness pass draws larger, thinner spheres, which blurs them together.
override radiusScale = 1.0;

@vertex
fn vertexMain(
  @builtin(vertex_index) vertex: u32,
  @builtin(instance_index) instance: u32,
) -> QuadVertex {
  let corner = vec2f(f32(vertex & 1u), f32(vertex >> 1u)) * 2.0 - 1.0;
  let particle = particles[instance];
  let world = particle.position * frame.cellSize + frame.tankMin;
  let center = (frame.view * vec4f(world, 1.0)).xyz;
  let crowding = smoothstep(0.3, 0.8, particle.density / PARTICLES_PER_CELL);
  let radius = radiusScale * frame.particleRadius * mix(DROPLET_SCALE, 1.0, crowding);
  let clip = frame.projection * vec4f(center + vec3f(corner * radius, 0.0), 1.0);
  return QuadVertex(clip, corner, center, particle.foam, radius);
}

// Height of the unit sphere above the quad. Discards pixels outside it.
fn sphereHeight(corner: vec2f) -> f32 {
  let squared = dot(corner, corner);
  if (squared > 1.0) {
    discard;
  }
  return sqrt(1.0 - squared);
}

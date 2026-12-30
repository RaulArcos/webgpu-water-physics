// Draws each particle as a camera-facing quad that the fragment stage treats as a sphere.

struct QuadVertex {
  @builtin(position) clip: vec4f,
  // -1 to 1 across the quad.
  @location(0) corner: vec2f,
  @location(1) viewCenter: vec3f,
  @location(2) @interpolate(flat) radius: f32,
  // How much denser than the spheres the water in them is, so that each stands for the right amount.
  @location(3) @interpolate(flat) volume: f32,
}

// Loose droplets are drawn smaller than particles that are part of a body of water.
const DROPLET_SCALE = 0.45;
// Particles are large next to a boat at sea. The foam draws finer spray there.
const DROPLET_SCALE_AT_SEA = 0.2;

// The thickness pass draws larger, thinner spheres, which blurs them together.
override radiusScale = 1.0;
// Leaves out what is not above the sea, for a pass that only spray matters to.
override onlySpray = false;
// Cells that a particle reaches at most, in that pass.
const WIDEST = 1.0;

// Cells between particles in still water.
const SPACING = 0.63;
// Substeps over which the flow around a particle has pulled its pieces apart.
const STRETCH_STEPS = 4.0;
// Substeps of its way along which they are strewn, like a trail.
const TRAIL_STEPS = 1.5;
// Smaller than this and drops would flicker.
const LEAST_PIXELS = 0.7;

// Outside of the view.
const NOT_DRAWN = QuadVertex(vec4f(2.0, 2.0, 2.0, 1.0), vec2f(0.0), vec3f(0.0), 0.0, 0.0);

fn hashed(seed: u32) -> vec4f {
  var v = vec4u(seed) * vec4u(1664525u, 747796405u, 2891336453u, 277803737u) + 1013904223u;
  v ^= v >> vec4u(15u);
  v *= vec4u(2654435769u, 3266489917u, 668265263u, 374761393u);
  v ^= v >> vec4u(13u);
  return vec4f(v >> vec4u(8u)) / 16777216.0;
}

// Where a piece is around its particle, in cells. They fill the water that it stands for, which the flow
// stretches.
fn pieceOffset(index: u32, piece: u32, chance: vec4f) -> vec3f {
  let particle = loadParticle(index);
  let corner = vec3f(vec3u(piece, piece >> 1u, piece >> 2u) & vec3u(1u)) - 0.5;
  let place = SPACING * (corner + 0.9 * (chance.xyz - 0.5));
  let pulled = STRETCH_STEPS * (particle.affine * place);
  let trail = particle.velocity * TRAIL_STEPS * (chance.w - 0.5);
  return place + pulled * min(1.0, 1.0 / max(length(pulled), 1e-6)) + trail;
}

@vertex
fn vertexMain(
  @builtin(vertex_index) vertex: u32,
  @builtin(instance_index) instance: u32,
) -> QuadVertex {
  let entry = drawnEntry(instance);
  let index = entry & INDEX_MASK;
  let position = particlePosition(index);
  if (isParked(index) || isUnderSea(position)) {
    return NOT_DRAWN;
  }
  let corner = vec2f(f32(vertex & 1u), f32(vertex >> 1u)) * 2.0 - 1.0;
  let velocity = particleVelocity(index);
  let density = particleDensity(index) / PARTICLES_PER_CELL;
  let crowding = smoothstep(0.3, 0.8, density);
  let droplet = select(DROPLET_SCALE, DROPLET_SCALE_AT_SEA, frame.seaDepth > 0.0);
  let whole = frame.particleRadius * mix(droplet, 1.0, crowding);
  var world = drawnWaterPosition(position, velocity);
  if (onlySpray) {
    let uv = (world.xz - frame.tankMin.xz) / (frame.tankMax.xz - frame.tankMin.xz);
    let level = textureSampleLevel(seaMap, seaSampler, uv, 0.0).g;
    let above = (world.y - frame.tankMin.y - frame.seaDepth) / frame.cellSize - level;
    if (above < SPRAY_HEIGHT.x - WIDEST) {
      return NOT_DRAWN;
    }
  }
  var radius = whole;
  var volume = 1.0;
  if (entry >> PIECE_SHIFT > 0u) {
    let piece = (entry >> PIECE_SHIFT) - 1u;
    let away = distance(world, frame.cameraPosition);
    let looseness = loosenessOf(entry);
    let share = splitShare(looseness, away, frame.splitReach);
    let chance = hashed(particleId(index) * PIECES + piece);
    world = drawnWaterPosition(position + share * pieceOffset(index, piece, chance), velocity);
    let pixel = 2.0 * away / (frame.resolution.y * frame.projection[1].y);
    // Spray is many fine drops and a few larger ones. Where the water is still packed, equal pieces leave no holes.
    let fine = mix(0.16, 0.5, chance.y * chance.y);
    radius *= mix(1.0, mix(0.5, fine, looseness), share);
    radius = max(radius, min(LEAST_PIXELS * pixel, whole));
    // Together they are as much water as the particle.
    volume = pow(whole / radius, 3.0) / f32(PIECES);
  }
  let center = (frame.view * vec4f(world, 1.0)).xyz;
  radius *= radiusScale;
  let clip = frame.projection * vec4f(center + vec3f(corner * radius, 0.0), 1.0);
  return QuadVertex(clip, corner, center, radius, volume);
}

// Height of the unit sphere above the quad. Discards pixels outside it.
fn sphereHeight(corner: vec2f) -> f32 {
  let squared = dot(corner, corner);
  if (squared > 1.0) {
    discard;
  }
  return sqrt(1.0 - squared);
}

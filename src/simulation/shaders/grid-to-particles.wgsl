// Step 4 of 4: particles read the new velocity back from the grid and move.

@group(0) @binding(0) var<uniform> params: SimulationParams;
@group(0) @binding(1) var<storage, read_write> particles: array<ParticleRow>;
@group(0) @binding(2) var<storage, read> grid: array<vec4f>;
@group(0) @binding(3) var<storage, read> colliders: array<Collider, MAX_COLLIDERS>;

// In cells. Solids farther away than this take no part of the kernel. With 4 it is off by only 0.01%,
// but that already changes how still water settles, while 6 gives the same as no limit.
const SHARE_REACH = 6.0;

// Density is measured with a smooth kernel that reaches into solids, where there is no water. It
// reads too low there, so water would pack against the solid and lift it less than it should. This
// is the share of the kernel outside a flat solid at the given distance. The exact form is an erf.
fn openShare(position: vec3f) -> f32 {
  var share = 1.0;
  for (var i = 0u; i < params.colliderCount; i++) {
    if (colliders[i].shape != SHAPE_NONE &&
      distance(position, colliders[i].center) < colliders[i].radius + SHARE_REACH) {
      share *= 0.5 + 0.5 * tanh(1.2 * colliderSurface(loadCollider(i), position).distance);
    }
  }
  return max(share, 0.3);
}

const WALL_MARGIN = 0.001;
// Half the distance between particles, in cells. Each stands for that much water around it, which has
// to stay out of solids too. Otherwise they displace too little water, and float too low.
const PARTICLE_RADIUS = 0.315;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= params.particleCount || isParked(id.x)) {
    return;
  }
  var position = particlePosition(id.x);
  let fraction = fractionAt(position);
  let weights = weightsAt(fraction);
  let nodes = nodesAround(vec3i(floor(position)));

  var velocity = vec3f(0.0);
  var affine = mat3x3f();
  var density = 0.0;
  var twist = mat3x3f();
  for (var z = 0; z < 3; z++) {
    for (var y = 0; y < 3; y++) {
      for (var x = 0; x < 3; x++) {
        let weight = weights[x].x * weights[y].y * weights[z].z;
        let toNode = vec3f(vec3i(x, y, z) - 1) - fraction;
        let value = grid[nodeIndex(nodes, x, y, z)];
        let weighted = value.xyz * nodeMirror(nodes, x, y, z) * weight;
        velocity += weighted;
        affine += mat3x3f(weighted * toNode.x, weighted * toNode.y, weighted * toNode.z);
        density += value.w * weight;
        if (HAS_TWIST) {
          let crossed = toNode * toNode.yzx;
          twist += mat3x3f(weighted * crossed.x, weighted * crossed.y, weighted * crossed.z);
        }
      }
    }
  }
  affine *= 4.0;
  twist *= 16.0;
  density /= openShare(position);

  // Pressure must not react to noise in the measured density, or still water starts to boil. So each
  // particle follows its own density through the flow, and the measurement only corrects the drift.
  let divergence = affine[0].x + affine[1].y + affine[2].z;
  let advected = particleDensity(id.x) * clamp(1.0 - divergence, 0.5, 1.5);
  density = mix(advected, density, params.densityCorrection);

  position += velocity;
  for (var i = 0u; i < params.colliderCount; i++) {
    // Loading a whole collider costs more than this, and most are far away.
    if (colliders[i].shape == SHAPE_NONE ||
      distance(position, colliders[i].center) > colliders[i].radius + PARTICLE_RADIUS) {
      continue;
    }
    let surface = colliderSurface(loadCollider(i), position);
    position -= surface.normal * min(surface.distance - PARTICLE_RADIUS, 0.0);
  }
  if (params.isLooped == 1) {
    let width = f32(params.gridSize.x);
    position.x -= width * floor(position.x / width);
  }
  let low = vec3f(params.windowOrigin);
  let high = low + vec3f(params.gridSize);
  position = clamp(position, low + WALL_MARGIN, high - WALL_MARGIN);

  storeParticle(id.x, Particle(position, density, velocity, 0u, affine, twist));
}

// Step 4 of 4: particles read the new velocity back from the grid and move.

@group(0) @binding(0) var<uniform> params: SimulationParams;
@group(0) @binding(1) var<storage, read_write> particles: array<Particle>;
@group(0) @binding(2) var<storage, read> grid: array<vec4f>;
@group(0) @binding(3) var<storage, read> colliders: array<Collider, MAX_COLLIDERS>;

// Density is measured with a smooth kernel that reaches into solids, where there is no water. It
// reads too low there, so water would pack against the solid and lift it less than it should. This
// is the share of the kernel outside a flat solid at the given distance. The exact form is an erf.
fn openShare(position: vec3f) -> f32 {
  var share = 1.0;
  for (var i = 0u; i < MAX_COLLIDERS; i++) {
    if (colliders[i].shape != SHAPE_NONE) {
      share *= 0.5 + 0.5 * tanh(1.2 * colliderSurface(colliders[i], position).distance);
    }
  }
  return max(share, 0.3);
}

const WALL_MARGIN = 0.001;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= params.particleCount) {
    return;
  }
  var position = particles[id.x].position;
  let kernel = kernelAt(position);

  var velocity = vec3f(0.0);
  var affine = mat3x3f();
  var density = 0.0;
  for (var z = 0; z < 3; z++) {
    for (var y = 0; y < 3; y++) {
      for (var x = 0; x < 3; x++) {
        let weight = kernel.weights[x].x * kernel.weights[y].y * kernel.weights[z].z;
        let toNode = vec3f(vec3i(x, y, z) - 1) - kernel.fraction;
        let node = nodeAt(kernel.base + vec3i(x, y, z));
        let value = grid[node.index];
        let weighted = value.xyz * node.mirror * weight;
        velocity += weighted;
        affine += mat3x3f(weighted * toNode.x, weighted * toNode.y, weighted * toNode.z);
        density += value.w * weight;
      }
    }
  }
  affine *= 4.0;
  density /= openShare(position);

  // Pressure must not react to noise in the measured density, or still water starts to boil. So each
  // particle follows its own density through the flow, and the measurement only corrects the drift.
  let divergence = affine[0].x + affine[1].y + affine[2].z;
  let advected = particles[id.x].density * clamp(1.0 - divergence, 0.5, 1.5);
  density = mix(advected, density, params.densityCorrection);

  position += velocity;
  for (var i = 0u; i < MAX_COLLIDERS; i++) {
    if (colliders[i].shape == SHAPE_NONE) {
      continue;
    }
    let surface = colliderSurface(colliders[i], position);
    position -= surface.normal * min(surface.distance, 0.0);
  }
  if (params.isLooped == 1) {
    let width = f32(params.gridSize.x);
    position.x -= width * floor(position.x / width);
  }
  position = clamp(position, vec3f(WALL_MARGIN), vec3f(params.gridSize) - WALL_MARGIN);

  // Fast water that has broken apart picks up air and turns white, then clears slowly.
  let sparse = 1.0 - smoothstep(0.35, 0.75, density / params.restDensity);
  let fast = smoothstep(0.15, 0.5, length(velocity) / params.soundSpeed);
  let foam = max(particles[id.x].foam * params.foamDecay, sparse * fast);

  particles[id.x] = Particle(position, density, velocity, foam, affine);
}

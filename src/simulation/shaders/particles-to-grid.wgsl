// Step 1 of 4: every particle adds its mass, momentum and internal forces to nearby grid nodes.

@group(0) @binding(0) var<uniform> params: SimulationParams;
@group(0) @binding(1) var<storage, read> particles: array<StoredParticle>;
@group(0) @binding(2) var<storage, read_write> accumulator: array<AccumulatorCell>;

const BULK_VISCOSITY = 0.2;

// Tait equation of state.
fn pressureAt(density: f32) -> f32 {
  let ratio = density / params.restDensity;
  let ratio2 = ratio * ratio;
  return params.stiffness * (ratio2 * ratio2 * ratio2 * ratio - 1.0);
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= params.particleCount) {
    return;
  }
  let particle = loadParticle(id.x);
  let density = max(particle.density, 1e-3);

  // Bulk viscosity resists only compression and expansion. It stops the pool from ringing like a
  // spring and leaves waves and swirls alone.
  let divergence = particle.affine[0].x + particle.affine[1].y + particle.affine[2].z;
  let damping = BULK_VISCOSITY * density * divergence;
  // Negative pressure is dropped, so water splits instead of pulling itself together.
  let pressure = max(0.0, pressureAt(density) - damping);

  let identity = mat3x3f(1, 0, 0, 0, 1, 0, 0, 0, 1);
  let strain = particle.affine + transpose(particle.affine);
  let stress = strain * (params.viscosity * density) - identity * pressure;

  // MLS-MPM: the stress term joins the affine velocity, so one matrix carries both.
  // The 4 is the inverse inertia of the quadratic kernel. Particles have unit mass.
  let affineMomentum = particle.affine - stress * (4.0 / density);

  let fraction = fractionAt(particle.position);
  let weights = weightsAt(fraction);
  let nodes = nodesAround(vec3i(floor(particle.position)));
  for (var z = 0; z < 3; z++) {
    for (var y = 0; y < 3; y++) {
      for (var x = 0; x < 3; x++) {
        let weight = weights[x].x * weights[y].y * weights[z].z;
        let toNode = vec3f(vec3i(x, y, z) - 1) - fraction;
        let node = nodeIndex(nodes, x, y, z);
        let momentum = weight * nodeMirror(nodes, x, y, z) *
          (particle.velocity + affineMomentum * toNode);
        atomicAdd(&accumulator[node].momentumX, toFixed(momentum.x));
        atomicAdd(&accumulator[node].momentumY, toFixed(momentum.y));
        atomicAdd(&accumulator[node].momentumZ, toFixed(momentum.z));
        atomicAdd(&accumulator[node].mass, toFixed(weight));
      }
    }
  }
}

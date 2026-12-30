// Step 1 of 4: every particle adds its mass, momentum and internal forces to nearby grid nodes.
//
// Many particles add to the same nodes, and adding in main memory is slow. Particles are sorted, so
// the 64 of a workgroup are close together. They first add up their shares in a box of nodes in the
// fast memory of the workgroup, and then only the sums go to the grid.

@group(0) @binding(0) var<uniform> params: SimulationParams;
@group(0) @binding(1) var<storage, read> particles: array<ParticleRow>;
@group(0) @binding(2) var<storage, read_write> accumulator: array<AccumulatorCell>;

const BULK_VISCOSITY = 0.3;

// Nodes. Fits the particles of a workgroup, see sort-key.wgsl, with room to drift until the next sort.
const BOX = vec3i(8, 6, 6);
const BOX_NODES = 288u;
// Further than any cell.
const FAR = 1 << 20;

// In fixed point: first the momentum of every node along x, then y, then z, then the mass. In that order
// the particles do not get in each other's way, because they mostly add to different memory banks.
var<workgroup> box: array<atomic<i32>, 4 * BOX_NODES>;
// Lowest node of the box.
var<workgroup> sharedCorner: vec3i;
// Where the particles are: how many, the sum of their cells, the highest one, and FAR minus the lowest one.
// Workgroup memory starts at zero, which is why the last one is turned around.
var<workgroup> count: atomic<i32>;
var<workgroup> sum: array<atomic<i32>, 3>;
var<workgroup> highest: array<atomic<i32>, 3>;
var<workgroup> lowest: array<atomic<i32>, 3>;

// Tait equation of state.
fn pressureAt(density: f32) -> f32 {
  let ratio = density / params.restDensity;
  let ratio2 = ratio * ratio;
  return params.stiffness * (ratio2 * ratio2 * ratio2 * ratio - 1.0);
}

// Velocity gradient of the momentum that a particle hands out.
fn affineMomentum(particle: Particle) -> mat3x3f {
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
  return particle.affine - stress * (4.0 / density);
}

// Momentum and mass that a particle gives to a node, in fixed point.
//
// With only a gradient, a particle hands out its velocity as a straight slope. Whatever curves inside of the
// kernel is lost in every substep, and swirls soon stop. The twist gives back the part that grows with xy, yz
// and zx, and adds up to nothing over all nodes. The part with xx, yy and zz would keep even more, but with it
// a deep pool never came to rest.
fn shareOf(particle: Particle, gradient: mat3x3f, fraction: vec3f, step: vec3i, weight: f32) -> vec4i {
  let toNode = vec3f(step - 1) - fraction;
  var velocity = particle.velocity + gradient * toNode;
  if (HAS_TWIST) {
    velocity += particle.twist * (toNode * toNode.yzx);
  }
  let momentum = weight * velocity;
  return vec4i(round(vec4f(momentum, weight) * FIXED_POINT_SCALE));
}

fn addToGrid(node: vec3i, share: vec4i) {
  let place = nodesAt(node);
  let index = cellIndex(place.cell);
  let mirrored = share.xyz * vec3i(place.mirror);
  atomicAdd(&accumulator[index].momentumX, mirrored.x);
  atomicAdd(&accumulator[index].momentumY, mirrored.y);
  atomicAdd(&accumulator[index].momentumZ, mirrored.z);
  atomicAdd(&accumulator[index].mass, share.w);
}

fn measureGroup(cell: vec3i) {
  atomicAdd(&count, 1);
  for (var axis = 0; axis < 3; axis++) {
    atomicAdd(&sum[axis], cell[axis]);
    atomicMax(&highest[axis], cell[axis]);
    atomicMax(&lowest[axis], FAR - cell[axis]);
  }
}

// Fits all particles if that is possible. Otherwise the box is around the average, so that a single droplet
// far away does not move it off the others.
fn placeBox() -> vec3i {
  var corner: vec3i;
  for (var axis = 0; axis < 3; axis++) {
    let average = atomicLoad(&sum[axis]) / max(atomicLoad(&count), 1);
    let middle = average - (BOX[axis] - 1) / 2;
    let least = atomicLoad(&highest[axis]) + 2 - BOX[axis];
    let most = FAR - atomicLoad(&lowest[axis]) - 1;
    corner[axis] = select(middle, clamp(middle, least, most), least <= most);
  }
  return corner;
}

fn scatter(particle: Particle, corner: vec3i) {
  let fraction = fractionAt(particle.position);
  let weights = weightsAt(fraction);
  let gradient = affineMomentum(particle);
  let first = vec3i(floor(particle.position)) - 1;
  let inBox = first - corner;
  let fits = all(inBox >= vec3i(0)) && all(inBox + 2 < BOX);
  let start = u32(inBox.x + BOX.x * (inBox.y + BOX.y * inBox.z));

  // Two loops, because compilers cannot unroll one that does both.
  if (!fits) {
    // Spray that has left its neighbours.
    for (var z = 0; z < 3; z++) {
      for (var y = 0; y < 3; y++) {
        for (var x = 0; x < 3; x++) {
          let step = vec3i(x, y, z);
          let weight = weights[x].x * weights[y].y * weights[z].z;
          addToGrid(first + step, shareOf(particle, gradient, fraction, step, weight));
        }
      }
    }
    return;
  }
  for (var z = 0; z < 3; z++) {
    for (var y = 0; y < 3; y++) {
      for (var x = 0; x < 3; x++) {
        let step = vec3i(x, y, z);
        let weight = weights[x].x * weights[y].y * weights[z].z;
        let share = shareOf(particle, gradient, fraction, step, weight);
        let node = start + u32(x + BOX.x * (y + BOX.y * z));
        atomicAdd(&box[node], share.x);
        atomicAdd(&box[node + BOX_NODES], share.y);
        atomicAdd(&box[node + 2u * BOX_NODES], share.z);
        atomicAdd(&box[node + 3u * BOX_NODES], share.w);
      }
    }
  }
}

@compute @workgroup_size(64)
fn main(
  @builtin(global_invocation_id) id: vec3u,
  @builtin(local_invocation_index) invocation: u32,
) {
  let exists = id.x < params.particleCount && !isParked(id.x);
  if (exists) {
    measureGroup(vec3i(floor(particlePosition(id.x))));
  }
  workgroupBarrier();
  if (invocation == 0u) {
    sharedCorner = placeBox();
  }
  let corner = workgroupUniformLoad(&sharedCorner);

  if (exists) {
    scatter(loadParticle(id.x), corner);
  }
  workgroupBarrier();

  for (var i = invocation; i < BOX_NODES; i += 64u) {
    let mass = atomicLoad(&box[i + 3u * BOX_NODES]);
    if (mass == 0) {
      continue;
    }
    let momentum = vec3i(
      atomicLoad(&box[i]),
      atomicLoad(&box[i + BOX_NODES]),
      atomicLoad(&box[i + 2u * BOX_NODES]),
    );
    let node = vec3i(i32(i) % BOX.x, i32(i) / BOX.x % BOX.y, i32(i) / (BOX.x * BOX.y));
    addToGrid(corner + node, vec4i(momentum, mass));
  }
}

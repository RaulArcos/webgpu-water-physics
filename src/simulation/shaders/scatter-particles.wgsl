// Copies every particle to its place among the sorted ones. Copies words, so it does not matter how
// particles are stored.

@group(0) @binding(0) var<uniform> params: SimulationParams;
@group(0) @binding(1) var<storage, read> unsorted: array<u32>;
@group(0) @binding(2) var<storage, read_write> sorted: array<u32>;
// The next free place for a particle with each sort key.
@group(0) @binding(3) var<storage, read_write> places: array<atomic<u32>>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= params.particleCount) {
    return;
  }
  let start = id.x * PARTICLE_WORDS;
  // Both formats start with the position.
  let position = bitcast<vec3f>(vec3u(unsorted[start], unsorted[start + 1u], unsorted[start + 2u]));
  let place = atomicAdd(&places[sortKey(position)], 1u) * PARTICLE_WORDS;
  for (var i = 0u; i < PARTICLE_WORDS; i++) {
    sorted[place + i] = unsorted[start + i];
  }
}

// After the window moved: particles that it left behind come in on the other side, as still water.

@group(0) @binding(0) var<uniform> params: SimulationParams;
@group(0) @binding(1) var<storage, read_write> particles: array<StoredParticle>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= params.particleCount) {
    return;
  }
  let low = vec2f(params.windowOrigin.xz);
  let size = vec2f(params.gridSize.xz);
  var particle = loadParticle(id.x);
  let turns = floor((particle.position.xz - low) / size);
  if (all(turns == vec2f(0.0))) {
    return;
  }
  let inside = particle.position.xz - turns * size;
  particle.position = vec3f(inside.x, particle.position.y, inside.y);
  particle.velocity = vec3f(0.0);
  particle.affine = mat3x3f();
  storeParticle(id.x, particle);
}

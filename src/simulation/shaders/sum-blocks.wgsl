// One level of a prefix sum: adds up every block of values.

@group(0) @binding(0) var<storage, read> values: array<u32>;
@group(0) @binding(1) var<storage, read_write> sums: array<u32>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= arrayLength(&sums)) {
    return;
  }
  var sum = 0u;
  let start = id.x * BLOCK_SIZE;
  let end = min(start + BLOCK_SIZE, arrayLength(&values));
  for (var i = start; i < end; i++) {
    sum += values[i];
  }
  sums[id.x] = sum;
}

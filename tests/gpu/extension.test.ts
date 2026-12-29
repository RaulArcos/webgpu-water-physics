import { describe, expect, it } from 'vitest';
import { createSimulation, device, pour, readParticles, run } from './harness';

describe.skipIf(!device)('coupled solvers', () => {
  it('run once per substep, also without any water', async () => {
    const simulation = createSimulation();
    let calls = 0;
    simulation.coupled.push(() => calls++);
    await run(simulation, 10 * simulation.config.timeStep);
    expect(calls).toBe(10);
    simulation.destroy();
  });

  it('can change the velocity that the particles are about to read', async () => {
    const simulation = createSimulation();
    pour(simulation, [-0.2, 0.4, -0.1], [0.2, 0.6, 0.1]);
    const pipeline = device!.createComputePipeline({
      layout: 'auto',
      compute: {
        module: device!.createShaderModule({
          code: /* wgsl */ `
            @group(0) @binding(0) var<storage, read_write> grid: array<vec4f>;
            @compute @workgroup_size(64)
            fn main(@builtin(global_invocation_id) id: vec3u) {
              if (id.x < arrayLength(&grid)) {
                grid[id.x] = vec4f(0.0, 0.0, 0.0, grid[id.x].w);
              }
            }`,
        }),
      },
    });
    const bindGroup = device!.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: simulation.gridBuffer } }],
    });
    simulation.coupled.push((pass) => {
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, bindGroup);
      pass.dispatchWorkgroups(Math.ceil(simulation.gridBuffer.size / 16 / 64));
    });
    const before = (await readParticles(simulation)).positions;
    await run(simulation, 0.2);
    const after = (await readParticles(simulation)).positions;
    simulation.destroy();
    // Something that stops all water each step holds it in the air.
    expect(after[0]![1]).toBeCloseTo(before[0]![1], 5);
  });
});

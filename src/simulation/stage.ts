import { SimulationParams } from './layouts';

/** Every solver shader uses this workgroup size, except for those that run once. */
const WORKGROUP_SIZE = 64;

/** One compute shader with everything it reads and writes. */
export interface Stage {
  readonly pipeline: GPUComputePipeline;
  readonly bindings: GPUBindGroup;
}

/** `buffers` go to group 0 in order. `SimulationParams` is available in every stage. */
export function createStage(
  device: GPUDevice,
  label: string,
  modules: readonly string[],
  buffers: readonly GPUBuffer[],
): Stage {
  const module = device.createShaderModule({
    label,
    code: [SimulationParams.wgsl, ...modules].join('\n'),
  });
  const pipeline = device.createComputePipeline({ label, layout: 'auto', compute: { module } });
  const bindings = device.createBindGroup({
    label,
    layout: pipeline.getBindGroupLayout(0),
    entries: buffers.map((buffer, binding) => ({ binding, resource: { buffer } })),
  });
  return { pipeline, bindings };
}

/** Runs a stage for `items` particles or cells, or a single workgroup without it. */
export function runStage(pass: GPUComputePassEncoder, stage: Stage, items = 1): void {
  pass.setPipeline(stage.pipeline);
  pass.setBindGroup(0, stage.bindings);
  pass.dispatchWorkgroups(Math.ceil(items / WORKGROUP_SIZE));
}

import { SimulationParams } from './layouts';

/** Every solver shader uses this workgroup size, except for those that run once. */
const WORKGROUP_SIZE = 64;

/** One compute shader with everything it reads and writes. */
export interface Stage {
  readonly pipeline: GPUComputePipeline;
  readonly bindings: GPUBindGroup;
}

/** `resources` go to group 0 in order. `SimulationParams` is available in every stage. */
export function createStage(
  device: GPUDevice,
  label: string,
  modules: readonly string[],
  resources: readonly (GPUBuffer | GPUTextureView)[],
): Stage {
  return bindStage(device, createStagePipeline(device, label, modules), resources);
}

/** The first half of `createStage`, for stages that get different buffers every time. */
export function createStagePipeline(
  device: GPUDevice,
  label: string,
  modules: readonly string[],
): GPUComputePipeline {
  const code = [SimulationParams.wgsl, ...modules].join('\n');
  const module = device.createShaderModule({ label, code });
  return device.createComputePipeline({ label, layout: 'auto', compute: { module } });
}

export function bindStage(
  device: GPUDevice,
  pipeline: GPUComputePipeline,
  resources: readonly (GPUBuffer | GPUTextureView)[],
): Stage {
  const bindings = device.createBindGroup({
    label: pipeline.label,
    layout: pipeline.getBindGroupLayout(0),
    entries: resources.map((resource, binding) => ({
      binding,
      resource: 'mapAsync' in resource ? { buffer: resource } : resource,
    })),
  });
  return { pipeline, bindings };
}

/** Runs a stage for `items` particles or cells, or a single workgroup without it. */
export function runStage(pass: GPUComputePassEncoder, stage: Stage, items = 1): void {
  pass.setPipeline(stage.pipeline);
  pass.setBindGroup(0, stage.bindings);
  pass.dispatchWorkgroups(Math.ceil(items / WORKGROUP_SIZE));
}

/** Runs a stage for as many workgroups as an earlier stage wrote into `workgroups`. */
export function runStageIndirect(
  pass: GPUComputePassEncoder,
  stage: Stage,
  workgroups: GPUBuffer,
): void {
  pass.setPipeline(stage.pipeline);
  pass.setBindGroup(0, stage.bindings);
  pass.dispatchWorkgroupsIndirect(workgroups, 0);
}

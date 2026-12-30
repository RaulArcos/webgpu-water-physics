import { Bindings, Pipeline } from '../gpu/pipeline';
import { SimulationParams } from './layouts';

/** Every solver shader uses this workgroup size, except for those that run once. */
const WORKGROUP_SIZE = 64;

/** One compute shader with everything it reads and writes. */
export interface Stage {
  readonly pipeline: Pipeline<GPUComputePipeline>;
  readonly bindings: Bindings;
}

export type StageResource = GPUBuffer | GPUTextureView | GPUSampler;

/** `resources` go to group 0 in order. `SimulationParams` is available in every stage. */
export function createStage(
  device: GPUDevice,
  label: string,
  modules: readonly string[],
  resources: readonly StageResource[],
): Stage {
  return bindStage(device, createStagePipeline(device, label, modules), resources);
}

/** The first half of `createStage`, for stages that get different buffers every time. */
export function createStagePipeline(
  device: GPUDevice,
  label: string,
  modules: readonly string[],
): Pipeline<GPUComputePipeline> {
  const code = [SimulationParams.wgsl, ...modules].join('\n');
  const module = device.createShaderModule({ label, code });
  const descriptor = { label, layout: 'auto', compute: { module } } as const;
  return new Pipeline(
    device,
    label,
    () => device.createComputePipeline(descriptor),
    () => device.createComputePipelineAsync(descriptor),
  );
}

export function bindStage(
  device: GPUDevice,
  pipeline: Pipeline<GPUComputePipeline>,
  resources: readonly StageResource[],
): Stage {
  const bindings = new Bindings(() =>
    device.createBindGroup({
      label: pipeline.label,
      layout: pipeline.handle.getBindGroupLayout(0),
      entries: resources.map((resource, binding) => ({
        binding,
        resource: 'mapAsync' in resource ? { buffer: resource } : resource,
      })),
    }),
  );
  return { pipeline, bindings };
}

/** Runs a stage for `items` particles or cells, or a single workgroup without it. */
export function runStage(pass: GPUComputePassEncoder, stage: Stage, items = 1): void {
  pass.setPipeline(stage.pipeline.handle);
  pass.setBindGroup(0, stage.bindings.handle);
  pass.dispatchWorkgroups(Math.ceil(items / WORKGROUP_SIZE));
}

/** Runs a stage for as many workgroups as an earlier stage wrote into `workgroups`. */
export function runStageIndirect(
  pass: GPUComputePassEncoder,
  stage: Stage,
  workgroups: GPUBuffer,
): void {
  pass.setPipeline(stage.pipeline.handle);
  pass.setBindGroup(0, stage.bindings.handle);
  pass.dispatchWorkgroupsIndirect(workgroups, 0);
}

/** Small helpers for the patterns every render pass repeats. */

import { Bindings, Pipeline } from '../gpu/pipeline';

export type RenderPipeline = Pipeline<GPURenderPipeline>;

export interface PassPipelineOptions {
  readonly label: string;
  /** WGSL modules, joined in order. */
  readonly code: readonly string[];
  readonly target: GPUColorTargetState;
  /** What `draw` covers: one triangle over the whole target, or one quad per instance. */
  readonly geometry: 'fullscreen' | 'quads';
  readonly depthFormat?: GPUTextureFormat;
  readonly constants?: Record<string, number>;
}

/** Shaders name their fragment stage `fragmentMain`, and quads their vertex stage `vertexMain`. */
export function createPassPipeline(
  device: GPUDevice,
  options: PassPipelineOptions,
): RenderPipeline {
  const { label, geometry, depthFormat, constants } = options;
  const module = device.createShaderModule({ label, code: options.code.join('\n') });
  const descriptor: GPURenderPipelineDescriptor = {
    label,
    layout: 'auto',
    vertex: {
      module,
      entryPoint: geometry === 'quads' ? 'vertexMain' : 'fullscreenVertex',
      ...(constants && geometry === 'quads' && { constants }),
    },
    fragment: {
      module,
      entryPoint: 'fragmentMain',
      targets: [options.target],
      ...(constants && { constants }),
    },
    primitive: { topology: geometry === 'quads' ? 'triangle-strip' : 'triangle-list' },
    ...(depthFormat && {
      depthStencil: { format: depthFormat, depthCompare: 'less', depthWriteEnabled: true },
    }),
  };
  return new Pipeline(
    device,
    label,
    () => device.createRenderPipeline(descriptor),
    () => device.createRenderPipelineAsync(descriptor),
  );
}

/** Binds `resources` to group 0 in order. */
export function bindResources(
  device: GPUDevice,
  pipeline: RenderPipeline,
  resources: readonly GPUBindingResource[],
): Bindings {
  return new Bindings(() =>
    device.createBindGroup({
      layout: pipeline.handle.getBindGroupLayout(0),
      entries: resources.map((resource, binding) => ({ binding, resource })),
    }),
  );
}

export interface Draw {
  readonly pipeline: RenderPipeline;
  readonly bindings: Bindings;
  /** Number of quads, or a buffer that starts with draw arguments. Omit for a fullscreen pass. */
  readonly quads?: number | GPUBuffer;
}

export interface PassTargets {
  readonly target: GPUTextureView;
  readonly depth?: GPUTextureView;
}

/** Records one render pass that clears its target. */
export function drawPass(
  encoder: GPUCommandEncoder,
  { target, depth }: PassTargets,
  ...draws: readonly Draw[]
): void {
  const pass = encoder.beginRenderPass({
    label: draws[0]?.pipeline.label,
    colorAttachments: [{ view: target, loadOp: 'clear', storeOp: 'store' }],
    ...(depth && {
      depthStencilAttachment: {
        view: depth,
        depthClearValue: 1,
        depthLoadOp: 'clear',
        depthStoreOp: 'discard',
      },
    }),
  });
  for (const { pipeline, bindings, quads } of draws) {
    pass.setPipeline(pipeline.handle);
    pass.setBindGroup(0, bindings.handle);
    if (quads === undefined) pass.draw(3);
    else if (typeof quads === 'number') pass.draw(4, quads);
    else pass.drawIndirect(quads, 0);
  }
  pass.end();
}

/** Textures that are created and destroyed together. */
export class TextureSet {
  readonly #textures: GPUTexture[] = [];

  constructor(
    readonly device: GPUDevice,
    readonly width: number,
    readonly height: number,
  ) {}

  /** `downscale` divides the size of the set. */
  createView(label: string, format: GPUTextureFormat, downscale = 1): GPUTextureView {
    const texture = this.device.createTexture({
      label,
      format,
      size: [Math.ceil(this.width / downscale), Math.ceil(this.height / downscale)],
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.#textures.push(texture);
    return texture.createView();
  }

  destroy(): void {
    for (const texture of this.#textures) texture.destroy();
  }
}

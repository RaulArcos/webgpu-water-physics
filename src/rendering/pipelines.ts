/** Small helpers for the patterns every render pass repeats. */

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
): GPURenderPipeline {
  const { label, geometry, depthFormat, constants } = options;
  const module = device.createShaderModule({ label, code: options.code.join('\n') });
  return device.createRenderPipeline({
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
  });
}

/** Binds `resources` to group 0 in order. */
export function bindResources(
  device: GPUDevice,
  pipeline: GPURenderPipeline,
  resources: readonly GPUBindingResource[],
): GPUBindGroup {
  return device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: resources.map((resource, binding) => ({ binding, resource })),
  });
}

export interface DrawOptions {
  readonly pipeline: GPURenderPipeline;
  readonly bindings: GPUBindGroup;
  readonly target: GPUTextureView;
  readonly depth?: GPUTextureView;
  /** Number of quads, or omit for a fullscreen pass. */
  readonly quads?: number;
}

/** Records one render pass that clears its target and makes a single draw call. */
export function drawPass(encoder: GPUCommandEncoder, options: DrawOptions): void {
  const { pipeline, bindings, target, depth, quads } = options;
  const pass = encoder.beginRenderPass({
    label: pipeline.label,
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
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, bindings);
  if (quads === undefined) pass.draw(3);
  else pass.draw(4, quads);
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

/** Where the pipelines of a `compileTogether` that is running leave what to wait for. */
const compiling = new WeakMap<GPUDevice, Promise<unknown>[]>();

/** A shader that may still be compiling. Using it before it is done waits for it. */
export class Pipeline<P extends GPUComputePipeline | GPURenderPipeline> {
  readonly label: string;
  readonly #compile: () => P;
  #handle: P | null = null;

  /** `compileAside` does the same as `compile` without holding up others. */
  constructor(device: GPUDevice, label: string, compile: () => P, compileAside: () => Promise<P>) {
    this.label = label;
    this.#compile = compile;
    compiling.get(device)?.push(
      compileAside().then((pipeline) => {
        this.#handle ??= pipeline;
      }),
    );
  }

  get handle(): P {
    return (this.#handle ??= this.#compile());
  }
}

/** A bind group that is made when it is first used, since its layout comes from the pipeline. */
export class Bindings {
  readonly #create: () => GPUBindGroup;
  #handle: GPUBindGroup | null = null;

  constructor(create: () => GPUBindGroup) {
    this.#create = create;
  }

  get handle(): GPUBindGroup {
    return (this.#handle ??= this.#create());
  }
}

/**
 * Runs `create` and compiles its shaders side by side. One after another, they can take many
 * seconds the first time that a browser sees them.
 */
export function compileTogether<T>(
  device: GPUDevice,
  create: () => T,
): { readonly result: T; readonly compiled: Promise<unknown> } {
  const pipelines: Promise<unknown>[] = [];
  compiling.set(device, pipelines);
  try {
    return { result: create(), compiled: Promise.all(pipelines) };
  } finally {
    compiling.delete(device);
  }
}

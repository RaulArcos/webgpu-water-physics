const MAX_TIMESTAMPS = 4096;

/**
 * Measures the GPU time of every compute stage and render pass, by label. Needs a device with the
 * `timestamp-query` feature.
 *
 * Only whole passes can be timed, so `wrap` returns an encoder that gives each stage its own. The
 * code that records the work does not have to know.
 */
export class StageTimer {
  /** Total milliseconds per label since the start or the last `reset`. */
  readonly totals = new Map<string, number>();
  readonly #queries: GPUQuerySet;
  readonly #resolved: GPUBuffer;
  readonly #readback: GPUBuffer;
  #labels: string[] = [];

  constructor(device: GPUDevice) {
    this.#queries = device.createQuerySet({ type: 'timestamp', count: MAX_TIMESTAMPS });
    const size = MAX_TIMESTAMPS * 8;
    this.#resolved = device.createBuffer({
      size,
      usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
    });
    this.#readback = device.createBuffer({
      size,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });
  }

  wrap(encoder: GPUCommandEncoder): GPUCommandEncoder {
    return new Proxy(encoder, {
      get: (target, name) => {
        if (name === 'beginComputePass') return () => this.#computePass(target);
        if (name === 'beginRenderPass') {
          return (descriptor: GPURenderPassDescriptor) =>
            target.beginRenderPass({
              ...descriptor,
              ...this.#timestamps(descriptor.label ?? 'render'),
            });
        }
        return bound(target, name);
      },
    });
  }

  /** Call on the same encoder after everything else is recorded. */
  resolve(encoder: GPUCommandEncoder): void {
    const count = this.#labels.length * 2;
    encoder.resolveQuerySet(this.#queries, 0, count, this.#resolved, 0);
    encoder.copyBufferToBuffer(this.#resolved, 0, this.#readback, 0, count * 8);
  }

  /** Call after submitting. */
  async collect(): Promise<void> {
    const labels = this.#labels;
    this.#labels = [];
    await this.#readback.mapAsync(GPUMapMode.READ);
    const times = new BigUint64Array(this.#readback.getMappedRange());
    // The GPU may note the start of a pass while the one before is still running.
    let finished = 0n;
    labels.forEach((label, i) => {
      const start = times[2 * i]! > finished ? times[2 * i]! : finished;
      const end = times[2 * i + 1]!;
      const elapsed = Math.max(Number(end - start) / 1e6, 0);
      finished = end;
      this.totals.set(label, (this.totals.get(label) ?? 0) + elapsed);
    });
    this.#readback.unmap();
  }

  reset(): void {
    this.totals.clear();
  }

  destroy(): void {
    this.#queries.destroy();
    this.#resolved.destroy();
    this.#readback.destroy();
  }

  /** Starts a new pass every time the pipeline changes. */
  #computePass(encoder: GPUCommandEncoder): GPUComputePassEncoder {
    let pass: GPUComputePassEncoder | null = null;
    const handler: Partial<GPUComputePassEncoder> = {
      setPipeline: (pipeline) => {
        pass?.end();
        pass = encoder.beginComputePass(this.#timestamps(pipeline.label));
        pass.setPipeline(pipeline);
        return undefined;
      },
      end: () => {
        pass?.end();
        return undefined;
      },
    };
    return new Proxy(handler, {
      get: (target, name) => {
        if (name in target) return target[name as keyof GPUComputePassEncoder];
        return bound(pass!, name);
      },
    }) as GPUComputePassEncoder;
  }

  #timestamps(label: string) {
    const beginningOfPassWriteIndex = this.#labels.length * 2;
    if (beginningOfPassWriteIndex + 2 > MAX_TIMESTAMPS) return {};
    this.#labels.push(label);
    return {
      timestampWrites: {
        querySet: this.#queries,
        beginningOfPassWriteIndex,
        endOfPassWriteIndex: beginningOfPassWriteIndex + 1,
      },
    };
  }
}

function bound(target: object, name: string | symbol): unknown {
  const value: unknown = Reflect.get(target, name);
  return typeof value === 'function' ? value.bind(target) : value;
}

import { WaterError } from '../errors';
import { compileTogether } from './pipeline';

/** Asks for the `features` too, but works without those that the GPU does not have. */
export async function requestDevice(features: readonly GPUFeatureName[] = []): Promise<GPUDevice> {
  // Typed as always present, but missing in browsers without WebGPU and on insecure origins.
  const gpu = (globalThis.navigator as Partial<Navigator> | undefined)?.gpu;
  if (!gpu) throw new WaterError('unsupported', 'WebGPU is not available in this browser');

  const adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) throw new WaterError('unsupported', 'No compatible GPU was found');

  try {
    return await adapter.requestDevice({
      label: 'webgpu-water-physics',
      requiredFeatures: features.filter((feature) => adapter.features.has(feature)),
      // The defaults stop at 128 MB per buffer. Ask for all there is, for large particle counts.
      requiredLimits: {
        maxBufferSize: adapter.limits.maxBufferSize,
        maxStorageBufferBindingSize: adapter.limits.maxStorageBufferBindingSize,
      },
    });
  } catch (cause) {
    throw new WaterError('unsupported', 'The GPU device could not be created', { cause });
  }
}

const ERROR_FILTERS = ['validation', 'internal', 'out-of-memory'] as const;

/**
 * Runs `create`, then waits until the GPU has built everything in it. Rejects if the driver refused
 * any of it, which WebGPU otherwise only mentions in the console.
 */
export async function buildOnGpu<T>(device: GPUDevice, create: () => T): Promise<T> {
  for (const filter of ERROR_FILTERS) device.pushErrorScope(filter);
  let built: ReturnType<typeof compileTogether<T>>;
  let scopes: Promise<GPUError | null>[];
  try {
    built = compileTogether(device, create);
  } finally {
    scopes = ERROR_FILTERS.map(() => device.popErrorScope());
  }
  const failure = built.compiled.then(
    () => null,
    (reason: unknown) => reason as Error,
  );
  const errors = [...(await Promise.all(scopes)), await failure];
  const error = errors.find((found) => found !== null);
  if (error) throw new WaterError('gpu-error', error.message);
  return built.result;
}

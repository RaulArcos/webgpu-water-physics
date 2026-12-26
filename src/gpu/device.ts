import { WaterError } from '../errors';

export async function requestDevice(): Promise<GPUDevice> {
  // Typed as always present, but missing in browsers without WebGPU and on insecure origins.
  const gpu = (globalThis.navigator as Partial<Navigator> | undefined)?.gpu;
  if (!gpu) throw new WaterError('unsupported', 'WebGPU is not available in this browser');

  const adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) throw new WaterError('unsupported', 'No compatible GPU was found');

  try {
    return await adapter.requestDevice({
      label: 'webgpu-water-physics',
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

export type WaterErrorCode =
  /** The browser or GPU has no usable WebGPU support. */
  | 'unsupported'
  /** An option has a value the engine cannot work with. */
  | 'invalid-option'
  /** The GPU driver refused a shader or a command. The message says which one. */
  | 'gpu-error'
  /** The GPU device went away while running. Create a new instance to recover. */
  | 'device-lost';

export class WaterError extends Error {
  override readonly name = 'WaterError';

  constructor(
    readonly code: WaterErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

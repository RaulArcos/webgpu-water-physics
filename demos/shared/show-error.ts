import { WaterError } from 'webgpu-water-physics';
import { hideLoading } from './loading';

/** Replaces the canvas with a plain explanation of what went wrong. */
export function showError(error: unknown): void {
  console.error(error);
  hideLoading();
  const message = document.createElement('p');
  message.className = 'error';
  message.textContent =
    error instanceof WaterError && error.code === 'unsupported'
      ? 'This demo needs WebGPU. Try a recent version of Chrome, Edge or Safari.'
      : `The simulation could not start: ${error instanceof Error ? error.message : String(error)}`;
  document.querySelector('canvas')?.replaceWith(message);
}

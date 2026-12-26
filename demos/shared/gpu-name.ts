/**
 * WebGPU only reveals the vendor and architecture. WebGL still gives the full name, and browsers
 * run both on the same GPU.
 */
export function gpuName(): string {
  const gl = document.createElement('canvas').getContext('webgl2');
  const info = gl?.getExtension('WEBGL_debug_renderer_info');
  if (!gl || !info) return 'Unknown';
  const renderer = String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL));
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  // Chrome wraps the name: "ANGLE (AMD, AMD Radeon 780M Graphics (0x1900) Direct3D11 ..., D3D11)"
  const wrapped = /^ANGLE \([^,]+, (.+?)(?: \(0x| Direct3D|, |\)$)/.exec(renderer);
  return wrapped?.[1] ?? renderer;
}

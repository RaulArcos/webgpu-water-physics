import { create, globals } from 'webgpu';
import { createRandom } from '../../src/math/random';
import type { Vec3 } from '../../src/math/vec3';
import { createSimulationConfig, type SimulationOptions } from '../../src/simulation/config';
import { FluidSimulation } from '../../src/simulation/fluid-simulation';
import { ParticleLayout } from '../../src/simulation/layouts';
import { fillBox } from '../../src/simulation/seeding';

Object.assign(globalThis, globals);

/**
 * Runs the real shaders through Dawn, the WebGPU implementation used by Chrome.
 * The instance has to stay referenced: devices crash once it is garbage collected.
 */
export const dawn = create([]);

async function requestTestDevice(): Promise<GPUDevice | null> {
  const adapter = await dawn.requestAdapter({ powerPreference: 'high-performance' });
  return (await adapter?.requestDevice()) ?? null;
}

/** Null on machines without a GPU, such as most CI runners. */
export const device = await requestTestDevice();

export interface ParticleSnapshot {
  /** World positions in metres. */
  readonly positions: [number, number, number][];
  /** m/s */
  readonly speeds: number[];
  /** 1 is undisturbed water. */
  readonly relativeDensity: number[];
}

export function createSimulation(options: Partial<SimulationOptions> = {}): FluidSimulation {
  if (!device) throw new Error('No GPU available');
  const resolved: SimulationOptions = {
    tank: { width: 1, height: 1, depth: 0.5 },
    cells: 40_000,
    gravity: [0, -9.81, 0],
    viscosity: 1e-6,
    maxFill: 0.6,
    ...options,
  };
  const simulation = new FluidSimulation(device, createSimulationConfig(resolved));
  simulation.setGravity(resolved.gravity);
  return simulation;
}

/** Fills a box with still water. */
export function pour(simulation: FluidSimulation, min: Vec3, max: Vec3): void {
  simulation.addParticles(
    fillBox({ min, max }, simulation.config.particleSpacing, createRandom(1)),
  );
}

/** Advances in short submissions so the driver never sees one very long command buffer. */
export async function run(simulation: FluidSimulation, seconds: number): Promise<void> {
  const steps = Math.round(seconds / simulation.config.timeStep);
  for (let done = 0; done < steps; done += 32) {
    const encoder = simulation.device.createCommandEncoder();
    simulation.step(encoder, Math.min(32, steps - done));
    simulation.device.queue.submit([encoder.finish()]);
  }
  await simulation.device.queue.onSubmittedWorkDone();
}

export async function readParticles(simulation: FluidSimulation): Promise<ParticleSnapshot> {
  const { particleCount, particleBuffer, config } = simulation;
  const size = particleCount * ParticleLayout.size;
  const staging = simulation.device.createBuffer({
    size,
    usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
  });
  const encoder = simulation.device.createCommandEncoder();
  encoder.copyBufferToBuffer(particleBuffer, 0, staging, 0, size);
  simulation.device.queue.submit([encoder.finish()]);
  await staging.mapAsync(GPUMapMode.READ);
  const data = new Float32Array(staging.getMappedRange().slice(0));
  staging.destroy();

  const { offsets, size: stride } = ParticleLayout;
  const at = (i: number, offset: number) => data[(i * stride + offset) / 4] ?? NaN;
  const { tankOrigin, cellSize, timeStep } = config;
  const snapshot: ParticleSnapshot = { positions: [], speeds: [], relativeDensity: [] };
  for (let i = 0; i < particleCount; i++) {
    const world = (axis: 0 | 1 | 2) =>
      at(i, offsets.position + axis * 4) * cellSize + tankOrigin[axis];
    snapshot.positions.push([world(0), world(1), world(2)]);
    const v = [0, 4, 8].map((o) => at(i, offsets.velocity + o));
    snapshot.speeds.push((Math.hypot(...v) * cellSize) / timeStep);
    snapshot.relativeDensity.push(at(i, offsets.density) / 4);
  }
  return snapshot;
}

/** Waits until floating colliders have their current pose. */
export async function syncColliders(simulation: FluidSimulation): Promise<void> {
  const encoder = simulation.device.createCommandEncoder();
  simulation.colliders.recordRead(encoder);
  simulation.device.queue.submit([encoder.finish()]);
  simulation.colliders.finishRead();
  await simulation.device.queue.onSubmittedWorkDone();
  await new Promise((resolve) => setTimeout(resolve, 20));
}

export const mean = (values: readonly number[]) =>
  values.reduce((sum, v) => sum + v, 0) / values.length;

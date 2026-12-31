import { create, globals } from 'webgpu';
import { createRandom } from '../../src/math/random';
import { length, scale, type Vec3 } from '../../src/math/vec3';
import {
  createSimulationConfig,
  PARTICLES_PER_CELL,
  type SimulationOptions,
} from '../../src/simulation/config';
import { FluidSimulation, type SolverOptions } from '../../src/simulation/fluid-simulation';
import { FoamLayout } from '../../src/simulation/layouts';
import { particleBytes } from '../../src/simulation/particle-format';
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
  readonly velocities: Vec3[];
  readonly speeds: number[];
  /** 1 is undisturbed water. */
  readonly relativeDensity: number[];
  /** Order in which they were added. */
  readonly ids: number[];
}

export function createSimulation(
  options: Partial<SimulationOptions> = {},
  solver: SolverOptions = {},
): FluidSimulation {
  if (!device) throw new Error('No GPU available');
  const resolved: SimulationOptions = {
    tank: { width: 1, height: 1, depth: 0.5 },
    cells: 40_000,
    gravity: [0, -9.81, 0],
    viscosity: 1e-6,
    maxFill: 0.6,
    // As much as most tests pour in.
    fillDepth: 0.4,
    ...options,
  };
  const simulation = new FluidSimulation(device, createSimulationConfig(resolved), solver);
  simulation.setGravity(resolved.gravity);
  return simulation;
}

/** Fills a box with still water. */
export function pour(simulation: FluidSimulation, min: Vec3, max: Vec3): void {
  simulation.addParticles(
    fillBox({ min, max }, simulation.config.particleSpacing, createRandom(1)),
  );
}

/** Advances in short submissions, like frames do. */
export async function run(simulation: FluidSimulation, seconds: number): Promise<void> {
  const steps = Math.round(seconds / simulation.config.timeStep);
  for (let done = 0; done < steps; done += 16) {
    const encoder = simulation.device.createCommandEncoder();
    simulation.step(encoder, Math.min(16, steps - done));
    simulation.device.queue.submit([encoder.finish()]);
  }
  await simulation.device.queue.onSubmittedWorkDone();
}

export async function readParticles(simulation: FluidSimulation): Promise<ParticleSnapshot> {
  const { particleCount, particleBuffer, config, format, drift } = simulation;
  const data = await readBuffer(simulation.device, particleBuffer, particleBytes(format));
  const words = new Uint32Array(data.buffer);
  const { tankOrigin, cellSize, timeStep } = config;
  const snapshot: ParticleSnapshot = {
    positions: [],
    speeds: [],
    velocities: [],
    relativeDensity: [],
    ids: [],
  };
  for (let i = 0; i < particleCount; i++) {
    const place = 4 * i;
    const motion = 4 * (format.capacity + i);
    const world = (axis: 0 | 1 | 2) =>
      data[place + axis]! * cellSize + tankOrigin[axis] + drift[axis];
    snapshot.positions.push([world(0), world(1), world(2)]);
    const velocity = scale(
      [data[motion]!, data[motion + 1]!, data[motion + 2]!],
      cellSize / timeStep,
    );
    snapshot.velocities.push(velocity);
    snapshot.speeds.push(length(velocity));
    snapshot.ids.push(words[motion + 3]!);
    snapshot.relativeDensity.push(format.readDensity(words[place + 3]!) / PARTICLES_PER_CELL);
  }
  return snapshot;
}

/** World positions of all the foam that is still there. */
export async function readFoam({ foam, device, config }: FluidSimulation): Promise<Vec3[]> {
  const data = await readBuffer(device, foam.buffer, foam.buffer.size);
  const { offsets, size } = FoamLayout;
  const { tankOrigin, cellSize } = config;
  const positions: Vec3[] = [];
  for (let start = 0; start < data.length; start += size / 4) {
    if (!(data[start + offsets.life / 4]! > 0)) continue;
    const world = (axis: 0 | 1 | 2) =>
      data[start + offsets.position / 4 + axis]! * cellSize + tankOrigin[axis];
    positions.push([world(0), world(1), world(2)]);
  }
  return positions;
}

export async function readBuffer(
  device: GPUDevice,
  buffer: GPUBuffer,
  size = buffer.size,
): Promise<Float32Array> {
  const staging = device.createBuffer({
    size,
    usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
  });
  const encoder = device.createCommandEncoder();
  encoder.copyBufferToBuffer(buffer, 0, staging, 0, size);
  device.queue.submit([encoder.finish()]);
  await staging.mapAsync(GPUMapMode.READ);
  const data = new Float32Array(staging.getMappedRange().slice(0));
  staging.destroy();
  return data;
}

/** Waits until floating colliders have their current pose. */
export async function syncColliders(simulation: FluidSimulation): Promise<void> {
  const encoder = simulation.device.createCommandEncoder();
  simulation.colliders.recordRead(encoder);
  simulation.device.queue.submit([encoder.finish()]);
  simulation.colliders.finishRead(0);
  await simulation.device.queue.onSubmittedWorkDone();
  await new Promise((resolve) => setTimeout(resolve, 20));
}

export const mean = (values: readonly number[]) =>
  values.reduce((sum, v) => sum + v, 0) / values.length;

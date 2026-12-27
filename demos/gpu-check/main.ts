// Finds out what goes wrong on a device that shows no water, or water that does not move. It looks
// inside the solver, so unlike the demos it does not go through the public API.

import { buildOnGpu, requestDevice } from '../../src/gpu/device';
import type { BoatCollider } from '../../src/simulation/collider';
import { createSimulationConfig } from '../../src/simulation/config';
import { FluidSimulation } from '../../src/simulation/fluid-simulation';
import { FoamLayout } from '../../src/simulation/layouts';
import { fillBox } from '../../src/simulation/seeding';
import { resolvePerformance, type PerformancePreset } from '../../src/performance';
import { createRandom } from '../../src/math/random';
import { gpuName } from '../shared/gpu-name';
import { StageTimer } from './stage-timer';

const report = document.querySelector('#report')!;
const say = (line: string) => report.append(`${line}\n`);

document.querySelector('#copy')!.addEventListener('click', () => {
  void navigator.clipboard.writeText(report.textContent);
});

async function read(device: GPUDevice, buffer: GPUBuffer, size: number): Promise<Float32Array> {
  const copy = device.createBuffer({
    size,
    usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
  });
  const encoder = device.createCommandEncoder();
  encoder.copyBufferToBuffer(buffer, 0, copy, 0, size);
  device.queue.submit([encoder.finish()]);
  await copy.mapAsync(GPUMapMode.READ);
  const data = new Float32Array(copy.getMappedRange().slice(0));
  copy.destroy();
  return data;
}

/** Averages over all particles. Not a number means that the solver blew up. */
async function describe({ device, config, ...simulation }: Snapshot): Promise<string> {
  const { size, offsets } = simulation.format;
  const data = await read(device, simulation.particleBuffer, simulation.particleCount * size);
  let height = 0;
  let speed = 0;
  for (let i = 0; i < data.length; i += size / 4) {
    const velocity = i + offsets.velocity / 4;
    height += data[i + offsets.position / 4 + 1]!;
    speed += Math.hypot(data[velocity]!, data[velocity + 1]!, data[velocity + 2]!);
  }
  const count = simulation.particleCount;
  return [
    `height ${((height / count) * config.cellSize).toFixed(4)} m`,
    `speed ${((speed / count) * (config.cellSize / config.timeStep)).toFixed(3)} m/s`,
  ].join(', ');
}

type Snapshot = Pick<
  FluidSimulation,
  'device' | 'config' | 'particleBuffer' | 'particleCount' | 'format'
>;

const TANK = { width: 4, height: 1, depth: 2 };
const FILL = 0.4;
const FRAME_SECONDS = 1 / 60;

/** Times the solver with the options of a preset, stage by stage where the GPU allows that. */
async function measure(device: GPUDevice, preset: PerformancePreset): Promise<void> {
  const options = resolvePerformance(preset);
  const config = createSimulationConfig({
    tank: TANK,
    cells: 40_000,
    gravity: [0, -9.81, 0],
    viscosity: 1e-6,
    maxFill: 0.6,
    stepSize: options.stepSize,
    ...(options.maxWaterDepth === 'water' && { maxWaterDepth: FILL * TANK.height }),
  });
  const simulation = await buildOnGpu(device, () => new FluidSimulation(device, config, options));
  simulation.sortInterval = options.sortInterval;
  simulation.findsSurface = options.skipHiddenParticles;
  simulation.setGravity([0, -9.81, 0]);
  const [x, y, z] = config.tankOrigin;
  const box = { min: [x, y, z], max: [-x, FILL * TANK.height, -z] } as const;
  simulation.addParticles(fillBox(box, config.particleSpacing, createRandom(1)));

  const steps = Math.max(Math.round(FRAME_SECONDS / config.timeStep), 1);
  const timer = device.features.has('timestamp-query') ? new StageTimer(device) : null;
  const run = async (frames: number, isTimed: boolean) => {
    for (let i = 0; i < frames; i++) {
      const encoder = device.createCommandEncoder();
      simulation.step(isTimed && timer ? timer.wrap(encoder) : encoder, steps);
      if (isTimed) timer?.resolve(encoder);
      device.queue.submit([encoder.finish()]);
      if (isTimed) await timer?.collect();
    }
    await device.queue.onSubmittedWorkDone();
  };
  await run(60, false);
  const started = performance.now();
  await run(60, false);
  const each = (performance.now() - started) / 60;
  say(`Preset ${preset}: ${each.toFixed(1)} ms for ${steps} steps, 1/60 s of water`);
  if (timer) {
    await run(30, true);
    const slowest = [...timer.totals].sort((a, b) => b[1] - a[1]).slice(0, 6);
    for (const [label, total] of slowest) say(`  ${label}: ${(total / 30).toFixed(2)} ms`);
  }
  timer?.destroy();
  simulation.destroy();
}

async function check(): Promise<void> {
  say(navigator.userAgent);
  say(`GPU: ${gpuName()}`);
  const device = await requestDevice(['timestamp-query']);
  const { vendor, architecture, description } = device.adapterInfo;
  say(`Adapter: ${[vendor, architecture, description].join(' / ')}`);
  let errors = 0;
  device.addEventListener('uncapturederror', ({ error }) => {
    if (errors++ < 5) say(`GPU error: ${error.message}`);
  });
  void device.lost.then((info) => say(`Device lost: ${info.message}`));

  const config = createSimulationConfig({
    tank: TANK,
    cells: 40_000,
    gravity: [0, -9.81, 0],
    viscosity: 1e-6,
    maxFill: 0.6,
  });
  let started = performance.now();
  const simulation = await buildOnGpu(device, () => new FluidSimulation(device, config));
  say(`Shaders built in ${Math.round(performance.now() - started)} ms`);

  simulation.setGravity([0, -9.81, 0]);
  const [x, y, z] = config.tankOrigin;
  simulation.addParticles(
    fillBox({ min: [x, y, z], max: [0, 0.8, -z] }, config.particleSpacing, Math.random),
  );
  const boat: BoatCollider = {
    shape: 'boat',
    position: [1, 0.7, 0],
    size: [0.8, 0.33, 0.31],
    density: 420,
  };
  const { particleBuffer, particleCount, format } = simulation;
  const snapshot = { device, config, particleBuffer, particleCount, format };
  say(`${particleCount} particles`);
  say(`Start: ${await describe(snapshot)}`);

  let done = 0;
  for (const steps of [1, 10, 100, 200]) {
    started = performance.now();
    let submits = 0;
    while (done < steps) {
      const substeps = Math.min(4, steps - done);
      simulation.setColliders([boat], substeps * config.timeStep);
      const encoder = device.createCommandEncoder();
      simulation.step(encoder, substeps);
      simulation.colliders.recordRead(encoder);
      device.queue.submit([encoder.finish()]);
      simulation.colliders.finishRead();
      done += substeps;
      submits++;
    }
    await device.queue.onSubmittedWorkDone();
    const each = (performance.now() - started) / submits;
    say(`After ${done} steps: ${await describe(snapshot)}, ${each.toFixed(1)} ms per frame`);
  }

  const foam = await read(device, simulation.foam.buffer, simulation.foam.buffer.size);
  let alive = 0;
  for (let i = FoamLayout.offsets.life / 4; i < foam.length; i += FoamLayout.size / 4) {
    if (foam[i]! > 0) alive++;
  }
  say(`Foam: ${alive}`);
  say(`Boat: ${boat.position.map((value) => value.toFixed(3)).join(', ')}`);
  simulation.destroy();

  for (const preset of ['quality', 'speed'] as const) await measure(device, preset);
  say(`Errors: ${errors}`);
  say('Done');
}

check().catch((error: unknown) => say(`Failed: ${String(error)}`));

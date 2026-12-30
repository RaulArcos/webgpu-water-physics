import { defineStruct, StructArray } from '../gpu/struct';
import { normalize, scale, type Vec3 } from '../math/vec3';
import type { Collider, Propeller } from './collider';
import { forceScale, WATER_DENSITY, type SimulationConfig } from './config';
import { colliderStructWgsl } from './layouts';
import colliderWgsl from './shaders/collider.wgsl?raw';
import runMachineryWgsl from './shaders/run-machinery.wgsl?raw';
import windowWgsl from './shaders/window.wgsl?raw';
import { createStage, runStage, type Stage } from './stage';

const MachineLayout = defineStruct('Machine', {
  /** Relative to the solid and along its own axes, like `direction`. */
  position: 'vec3f',
  /** Its slot. */
  collider: 'u32',
  /** The way a propeller pushes the solid, or the normal of a fin. */
  direction: 'vec3f',
  kind: 'u32',
  /** Momentum per substep. Only for propellers. */
  thrust: 'f32',
  area: 'f32',
  /** Radians that a propeller has turned. Only to draw it. */
  angle: 'f32',
  /** Whether a propeller hangs from an outboard motor. Only to draw it. */
  isOutboard: 'u32',
});

const BOW: Vec3 = [1, 0, 0];

const PROPELLER = 0;
const FIN = 1;
/** On all solids together. */
export const MAX_MACHINES = 64;

/** The struct and its constants, for the solver and the renderer. */
export const machineWgsl = `${MachineLayout.wgsl}
const MAX_MACHINES = ${MAX_MACHINES};
const PROPELLER = ${PROPELLER}u;
`;

/** Radii that a propeller moves the water back in one turn. */
const PITCH = 3.2;

export interface MachinerySources {
  readonly params: GPUBuffer;
  readonly colliders: GPUBuffer;
  readonly grid: GPUBuffer;
}

/** The propellers and fins of floating solids. */
export class Machinery {
  /** Machines in use. */
  count = 0;
  readonly #device: GPUDevice;
  readonly #config: SimulationConfig;
  readonly #machines = new StructArray(MachineLayout, MAX_MACHINES);
  /** Uniforms, in the layout of `machineWgsl`. */
  readonly buffer: GPUBuffer;
  readonly #run: Stage;
  readonly #angles = new WeakMap<Propeller, number>();

  constructor(device: GPUDevice, config: SimulationConfig, sources: MachinerySources) {
    this.#device = device;
    this.#config = config;
    this.buffer = device.createBuffer({
      label: 'machines',
      size: MachineLayout.size * MAX_MACHINES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.#run = createStage(
      device,
      'run machinery',
      [machineWgsl, colliderStructWgsl, colliderWgsl, windowWgsl, runMachineryWgsl],
      [sources.params, this.buffer, sources.colliders, sources.grid],
    );
  }

  /** Call once per frame with the collider in each slot. `elapsed` is in seconds. */
  update(slots: readonly (Collider | null)[], elapsed: number): void {
    this.count = 0;
    slots.forEach((collider, slot) => {
      // Only what floats can be pushed.
      if (collider?.density === undefined) return;
      for (const propeller of collider.propellers ?? []) {
        const { position, direction = BOW, radius, thrust, mount } = propeller;
        this.#add(slot, PROPELLER, position, direction, Math.PI * radius ** 2, {
          thrust: thrust * forceScale(this.#config),
          angle: this.#turn(propeller, elapsed),
          isOutboard: mount === 'outboard' ? 1 : 0,
        });
      }
      for (const { position, normal, area } of collider.fins ?? []) {
        this.#add(slot, FIN, position, normal, area);
      }
    });
    if (this.count === 0) return;
    const { data } = this.#machines;
    this.#device.queue.writeBuffer(this.buffer, 0, data, 0, this.count * MachineLayout.size);
  }

  step(pass: GPUComputePassEncoder): void {
    if (this.count > 0) runStage(pass, this.#run);
  }

  destroy(): void {
    this.buffer.destroy();
  }

  #add(
    collider: number,
    kind: number,
    position: Vec3,
    direction: Vec3,
    area: number,
    { thrust = 0, angle = 0, isOutboard = 0 } = {},
  ): void {
    if (this.count === MAX_MACHINES) return;
    const { cellSize } = this.#config;
    this.#machines.set(this.count++, {
      position: scale(position, 1 / cellSize),
      collider,
      direction: normalize(direction),
      kind,
      thrust,
      area: area / cellSize ** 2,
      angle,
      isOutboard,
    });
  }

  /** Turns the blades as fast as it takes to give the water behind them this push. */
  #turn(propeller: Propeller, elapsed: number): number {
    const { radius, thrust } = propeller;
    const wash = Math.sqrt((2 * Math.abs(thrust)) / (WATER_DENSITY * Math.PI * radius ** 2));
    const speed = (Math.sign(thrust) * 2 * Math.PI * wash) / (PITCH * radius);
    const angle = ((this.#angles.get(propeller) ?? 0) + speed * elapsed) % (2 * Math.PI);
    this.#angles.set(propeller, angle);
    return angle;
  }
}

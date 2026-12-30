import { StructArray } from '../gpu/struct';
import { angularVelocity, NO_ROTATION, type Quaternion } from '../math/quaternion';
import { add, length, scale, subtract, type Vec3 } from '../math/vec3';
import { ballastOf, colliderExtent, massProperties, shapeId, type Collider } from './collider';
import { forceScale, particleMass, type SimulationConfig } from './config';
import { ColliderLayout, MAX_COLLIDERS } from './layouts';

const NONE: Vec3 = [0, 0, 0];

interface Slot {
  readonly collider: Collider;
  /** Pose the GPU has. A different one on the collider means the user moved it. */
  position: Vec3;
  rotation: Quaternion;
  readonly startPosition: Vec3;
  readonly startRotation: Quaternion;
  force: Vec3;
  torque: Vec3;
  /** How far the waves of the sea raise it, in metres. The GPU keeps `position` without that. */
  lift: number;
  /** Whether the GPU still needs a zero velocity for a solid that stopped moving. */
  moving: boolean;
  /** Of a fixed solid that is moved, in metres and radians per second. */
  velocity: Vec3;
  spin: Vec3;
}

/**
 * Keeps the GPU's copy of the colliders in step with the user's objects.
 *
 * Each collider gets a slot for as long as it is in the list. Fixed colliders are uploaded when
 * they move. Floating ones are moved by the GPU, and their pose is read back into the object.
 */
export class ColliderSet {
  readonly buffer: GPUBuffer;
  readonly #device: GPUDevice;
  readonly #config: SimulationConfig;
  readonly #readback: GPUBuffer;
  readonly #slots: (Slot | null)[] = Array.from({ length: MAX_COLLIDERS }, () => null);
  #reading = false;
  /** How far the tank has moved from where it started, in metres. */
  #drift: Vec3 = NONE;
  /** Slots with a pose set from here since the last read began, which knows only the old one. */
  readonly #changed = new Set<number>();

  constructor(device: GPUDevice, config: SimulationConfig) {
    this.#device = device;
    this.#config = config;
    const size = ColliderLayout.size * MAX_COLLIDERS;
    const { STORAGE, COPY_DST, COPY_SRC, MAP_READ } = GPUBufferUsage;
    this.buffer = device.createBuffer({
      label: 'colliders',
      size,
      usage: STORAGE | COPY_DST | COPY_SRC,
    });
    this.#readback = device.createBuffer({
      label: 'collider readback',
      size,
      usage: MAP_READ | COPY_DST,
    });
  }

  /** The collider in each slot, in the order the shaders see them. */
  get slots(): readonly (Collider | null)[] {
    return this.#slots.map((slot) => slot?.collider ?? null);
  }

  /** Up to the last slot in use. */
  get count(): number {
    return this.#slots.findLastIndex((slot) => slot !== null) + 1;
  }

  /** Call once per frame. `elapsed` is used to work out how fast each fixed collider moves. */
  update(colliders: readonly Collider[], elapsed: number): void {
    const wanted = new Set(colliders);
    this.#slots.forEach((slot, index) => {
      if (slot && !wanted.has(slot.collider)) {
        this.#slots[index] = null;
        this.#device.queue.writeBuffer(this.buffer, index * ColliderLayout.size, EMPTY_SLOT);
      }
    });

    const present = new Set(this.#slots.map((slot) => slot?.collider));
    for (const collider of wanted) {
      if (present.has(collider)) continue;
      const index = this.#slots.indexOf(null);
      if (index === -1) break;
      const { position, rotation = NO_ROTATION } = collider;
      this.#slots[index] = {
        collider,
        position,
        rotation,
        startPosition: position,
        startRotation: rotation,
        force: collider.force ?? NONE,
        torque: collider.torque ?? NONE,
        lift: 0,
        moving: false,
        velocity: NONE,
        spin: NONE,
      };
      this.#upload(index, [0, 0, 0], [0, 0, 0]);
    }

    this.#slots.forEach((slot, index) => {
      if (!slot) return;
      this.#follow(slot, index, elapsed);
      this.#updateForces(slot, index);
    });
  }

  /** Call when the tank moves and the GPU shifts its copy of the colliders by as much. */
  set drift(value: Vec3) {
    this.#drift = value;
  }

  /** Puts the tank somewhere else without help from the GPU. */
  jump(drift: Vec3): void {
    this.#drift = drift;
    this.#slots.forEach((_, index) => this.#upload(index, NONE, NONE));
  }

  /** Puts floating colliders back where they started. */
  reset(): void {
    this.#slots.forEach((slot, index) => {
      if (slot?.collider.density === undefined) return;
      slot.collider.position = slot.position = slot.startPosition;
      slot.collider.rotation = slot.rotation = slot.startRotation;
      slot.lift = 0;
      this.#upload(index, [0, 0, 0], [0, 0, 0]);
    });
  }

  /** Records a copy of the colliders. Call `finishRead` after submitting. */
  recordRead(encoder: GPUCommandEncoder): void {
    if (!this.#reading) encoder.copyBufferToBuffer(this.buffer, 0, this.#readback, 0);
  }

  finishRead(): void {
    if (this.#reading || !this.#slots.some((slot) => slot?.collider.density !== undefined)) return;
    this.#reading = true;
    const drift = this.#drift;
    this.#changed.clear();
    this.#readback.mapAsync(GPUMapMode.READ).then(
      () => {
        const data = new Float32Array(this.#readback.getMappedRange().slice(0));
        this.#readback.unmap();
        this.#reading = false;
        this.#applyPoses(data, drift);
      },
      // Mapping only fails when the buffer or device is destroyed, and then nobody needs the data.
      () => undefined,
    );
  }

  destroy(): void {
    this.buffer.destroy();
    this.#readback.destroy();
  }

  #follow(slot: Slot, index: number, elapsed: number): void {
    const { position, rotation = NO_ROTATION, density } = slot.collider;
    const moved = position !== slot.position || rotation !== slot.rotation;
    if (!moved && !slot.moving) return;

    const isFixed = density === undefined && moved && elapsed > 0;
    if (isFixed) {
      slot.velocity = scale(subtract(position, slot.position), 1 / elapsed);
      slot.spin = angularVelocity(slot.rotation, rotation, elapsed);
    } else if (density === undefined || !slot.moving) {
      slot.velocity = slot.spin = NONE;
    }
    // Otherwise it was just let go while it moved, and keeps its speed.
    const { velocity, spin } = slot;
    slot.position = position;
    slot.rotation = rotation;
    slot.moving = isFixed;
    this.#upload(index, velocity, spin);
  }

  /** Written on its own, so the pose that the GPU worked out is left alone. */
  #updateForces(slot: Slot, index: number): void {
    const { force = NONE, torque = NONE } = slot.collider;
    if (force === slot.force && torque === slot.torque) return;
    slot.force = force;
    slot.torque = torque;

    const { offsets, size } = ColliderLayout;
    const data = new StructArray(ColliderLayout);
    data.set(0, this.#solverForces(slot));
    // What comes after the forces belongs to the GPU, and not every frame has a substep to restore it.
    this.#device.queue.writeBuffer(
      this.buffer,
      index * size + offsets.push,
      data.data,
      offsets.push,
      offsets.lift - offsets.push,
    );
  }

  #solverForces({ force, torque }: Slot): { push: Vec3; twist: Vec3 } {
    const toPush = forceScale(this.#config);
    return { push: scale(force, toPush), twist: scale(torque, toPush / this.#config.cellSize) };
  }

  #upload(index: number, velocity: Vec3, spin: Vec3): void {
    const slot = this.#slots[index];
    if (!slot) return;
    this.#changed.add(index);

    const { collider, rotation } = slot;
    const position = subtract(slot.position, [0, slot.lift, 0]);
    const { cellSize, timeStep, tankOrigin } = this.#config;
    const extent = scale(colliderExtent(collider), 1 / cellSize);
    const body = massProperties(collider);
    const unit = particleMass(this.#config);
    const inverse = (moment: number) => (unit * cellSize ** 2) / moment;

    const data = new StructArray(ColliderLayout);
    data.set(0, {
      center: scale(subtract(position, add(tankOrigin, this.#drift)), 1 / cellSize),
      shape: shapeId(collider),
      extent,
      radius: length(extent),
      velocity: scale(velocity, timeStep / cellSize),
      lastVelocity: scale(velocity, timeStep / cellSize),
      inverseMass: body ? unit / body.mass : 0,
      angularVelocity: scale(spin, timeStep),
      steady: collider.steady && this.#config.sea ? 1 : 0,
      keelGap:
        collider.shape === 'boat' && this.#config.sea ? (collider.keelGap ?? 0) / cellSize : 0,
      rotation,
      ballast: scale(ballastOf(collider), 1 / cellSize),
      inverseInertia: body ? body.inertia.map(inverse) : NONE,
      ...this.#solverForces(slot),
    });
    this.#device.queue.writeBuffer(this.buffer, index * ColliderLayout.size, data.data);
  }

  /** `drift` is what it was when the data was copied. */
  #applyPoses(data: Float32Array, drift: Vec3): void {
    const { cellSize } = this.#config;
    const corner = add(this.#config.tankOrigin, drift);
    const { offsets, size } = ColliderLayout;
    this.#slots.forEach((slot, index) => {
      if (this.#changed.has(index)) return;
      if (slot?.collider.density === undefined) return;
      // The user moved it while the read was on its way. The next update uploads that.
      if (slot.collider.position !== slot.position) return;
      const start = (index * size) / 4;
      const at = (offset: number) => data[start + offset / 4]!;
      const { center, rotation, lift } = offsets;
      slot.lift = at(lift) * cellSize;
      slot.collider.position = slot.position = [
        at(center) * cellSize + corner[0],
        at(center + 4) * cellSize + corner[1] + slot.lift,
        at(center + 8) * cellSize + corner[2],
      ];
      slot.collider.rotation = slot.rotation = [
        at(rotation),
        at(rotation + 4),
        at(rotation + 8),
        at(rotation + 12),
      ];
    });
  }
}

const EMPTY_SLOT = new ArrayBuffer(ColliderLayout.size);

import { WaterError } from '../errors';
import { NO_ROTATION, rotateVector, type Quaternion } from '../math/quaternion';
import { subtract, type Vec3 } from '../math/vec3';
import type { Motion } from './pose';

/**
 * Pushes water one way and with that the solid the other way. It has to be under water for that, and
 * loses push as the solid gets faster, because its power stays the same.
 *
 * Positions and directions of machines are relative to the solid's centre, along its own axes.
 */
export interface Propeller {
  /** Metres. */
  position: Vec3;
  /** Where it pushes the solid. Defaults to the bow of a boat, +X. */
  direction?: Vec3;
  /** Metres. A large one is better at pushing something heavy and slow. */
  readonly radius: number;
  /** Newtons while standing still. Negative values push backwards. */
  thrust: number;
  /** What to draw between it and the hull. Defaults to `shaft`. `outboard` is a leg that goes up. */
  readonly mount?: 'shaft' | 'outboard';
}

/** A flat plate that water flows along easily, but not through. */
export interface Fin {
  /** Metres. */
  position: Vec3;
  /** At a right angle to the plate. Turn it to steer. */
  normal: Vec3;
  /** m² */
  readonly area: number;
}

interface ColliderBase {
  /** Centre of the solid. Assign a new value to move it. */
  position: Vec3;
  /** Use `rotationAround` to create one. */
  rotation?: Quaternion;
  /**
   * In kg/m³. Set it to let the water carry the solid: below 1000 it floats, above it sinks.
   * `position` and `rotation` then follow the solid, a few frames late: `water.poseOf` knows where it is by
   * now. Without a density, the solid stays where you put it.
   *
   * Floating solids should be at least a few grid cells thick. They bounce off the tank walls, but
   * pass through other solids.
   */
  density?: number;
  /**
   * Extra push on a floating solid in newtons, such as an engine or an anchor. In world directions,
   * at the centre. Stays on until you change it.
   */
  force?: Vec3;
  /** Extra turning force on a floating solid, in newton metres around the world axes. */
  torque?: Vec3;
  /** How a floating solid moves, as late as its `position`. Set by the water. */
  motion?: Motion;
  /**
   * True to carry a floating solid by the water that its shape pushes away at the level of a calm sea,
   * and not by the particles below it. For big ships in shallow water, where only a few particles fit
   * under the keel. The water still pushes it sideways, and it still makes waves. Needs a `detailArea`.
   *
   * A number from 0 to 1 is the share that is carried like that. Slim and fast hulls need some of it: for the grid
   * they have a flat bottom, on which they would skip from wave to wave.
   */
  readonly steady?: boolean | number;
  /**
   * Metres at the bottom of a boat that the water flows through as if they were not there. In shallow
   * water, a deep hull pushes most of the sea ahead of it. That part is carried by the water that its
   * shape pushes away, and resists sliding sideways much more than going ahead, like any long hull. The
   * water really presses on the rest. Needs a `detailArea`. Defaults to 0.
   */
  readonly keelGap?: number;
  /**
   * Where its weight sits, in metres from its centre along its own axes. Low weight turns a tilted
   * solid upright again, and weight further aft raises the bow. Boats have it low by default, and
   * everything else in the middle.
   */
  readonly ballast?: Vec3;
  /** Only on floating solids. All of them together can have 96 propellers and fins. */
  propellers?: readonly Propeller[];
  /** Rudders and keels. Only on floating solids. */
  fins?: readonly Fin[];
  /** `#rgb` or `#rrggbb`. Defaults to the `colliderColor` of the appearance. */
  color?: string;
  /** False to feel but not see it, for example because an extension draws something in its place. */
  visible?: boolean;
  /** True to keep it from what `extensions` put into the tank, so that only the water feels it. */
  waterOnly?: boolean;
}

export interface SphereCollider extends ColliderBase {
  readonly shape: 'sphere';
  readonly radius: number;
}

export interface BoxCollider extends ColliderBase {
  readonly shape: 'box';
  /** Full size on each axis. */
  readonly size: Vec3;
  /**
   * True for a container that is open at the top, such as the hold of a barge. Its walls and floor are
   * two grid cells thick. `density` is that of the whole box, with the air in it. Drawn as a box.
   */
  readonly hollow?: boolean;
}

/**
 * The bucket of a digger: an open shell between two side plates. Its opening looks towards negative y,
 * and `BUCKET_PROFILE` has the outline. Meant to be moved by you, without a `density`. Drawn as a box.
 */
export interface BucketCollider extends ColliderBase {
  readonly shape: 'bucket';
  /** Full size on each axis. The inside has to be a few grid cells wide. */
  readonly size: Vec3;
}

/** Outline of a bucket seen from the side, from the teeth around to the hinge, as shares of its size. */
export const BUCKET_PROFILE = [
  [1, 0],
  [0.77, 0.66],
  [0.49, 1],
  [0.18, 0.83],
  [0.03, 0.2],
] as const;

/**
 * `dinghy` is a small open boat, `freighter` a cargo ship with containers, and `catamaran` a fast boat on two
 * slim hulls.
 */
export type BoatModel = 'dinghy' | 'workboat' | 'freighter' | 'catamaran';

/** A boat with its bow towards +X. */
export interface BoatCollider extends ColliderBase {
  readonly shape: 'boat';
  /** What kind of boat it is. Defaults to `workboat`. */
  readonly model?: BoatModel;
  /**
   * Length, height from keel to cabin roof, and width. Masts are taller than that. A dinghy has no
   * cabin, and its sides reach a bit over half the height.
   */
  readonly size: Vec3;
}

/** A solid in the water. */
export type Collider = SphereCollider | BoxCollider | BoatCollider | BucketCollider;

/** Values of `shape` in the shaders. 0 marks an unused slot. */
export const SHAPE_IDS = {
  sphere: 1,
  box: 2,
  workboat: 3,
  dinghy: 4,
  freighter: 5,
  bucket: 7,
  container: 8,
  catamaran: 9,
} as const;

export function shapeId(collider: Collider): number {
  if (collider.shape === 'boat') return SHAPE_IDS[boatModel(collider)];
  if (collider.shape === 'box' && collider.hollow) return SHAPE_IDS.container;
  return SHAPE_IDS[collider.shape];
}

/** Volumes relative to the bounding box. Matches `boatDistance` in collider.wgsl. */
const BOAT_FILLS: Readonly<Record<BoatModel, number>> = {
  dinghy: 0.3,
  workboat: 0.36,
  freighter: 0.41,
  catamaran: 0.23,
};

const boatModel = ({ model = 'workboat' }: BoatCollider): BoatModel => model;

/** Whether water could be inside of it. */
export const isVessel = (collider: Collider): collider is BoxCollider | BucketCollider =>
  collider.shape === 'bucket' || (collider.shape === 'box' && collider.hollow === true);

export function isInBox({ position, rotation, size }: BoxCollider | BucketCollider, point: Vec3) {
  const offset = subtract(point, position);
  const [x, y, z, w] = rotation ?? NO_ROTATION;
  const local = rotateVector([-x, -y, -z, w], offset);
  return local.every((distance, axis) => Math.abs(distance) < size[axis]! / 2);
}

/** Half the size on each axis. */
export function colliderExtent(collider: Collider): Vec3 {
  if (collider.shape === 'sphere') return [collider.radius, collider.radius, collider.radius];
  const [x, y, z] = collider.size;
  return [x / 2, y / 2, z / 2];
}

/** How far below and behind its middle a boat has its weight, relative to half its height and length. */
const BOAT_BALLAST = { depth: 0.7, aft: 0.21 } as const;

/** Where the weight sits, in metres from the centre. */
export function ballastOf(collider: Collider): Vec3 {
  if (collider.ballast) return collider.ballast;
  if (collider.shape !== 'boat') return [0, 0, 0];
  const [length, height] = colliderExtent(collider);
  // The hull is fuller at the stern, so its lift acts there too.
  return [-BOAT_BALLAST.aft * length, -BOAT_BALLAST.depth * height, 0];
}

export interface MassProperties {
  readonly mass: number;
  /** Moments of inertia around the solid's own axes. */
  readonly inertia: Vec3;
}

/** In kg and metres, or null for a solid that does not move by itself. */
export function massProperties(collider: Collider): MassProperties | null {
  const { density } = collider;
  if (density === undefined) return null;
  if (!(density > 0)) throw new WaterError('invalid-option', 'density must be greater than 0');

  if (collider.shape === 'sphere') {
    const mass = density * (4 / 3) * Math.PI * collider.radius ** 3;
    const moment = 0.4 * mass * collider.radius ** 2;
    return { mass, inertia: [moment, moment, moment] };
  }
  const [x, y, z] = collider.size;
  const mass =
    density * x * y * z * (collider.shape === 'boat' ? BOAT_FILLS[boatModel(collider)] : 1);
  return {
    mass,
    inertia: [
      (mass * (y * y + z * z)) / 12,
      (mass * (x * x + z * z)) / 12,
      (mass * (x * x + y * y)) / 12,
    ],
  };
}

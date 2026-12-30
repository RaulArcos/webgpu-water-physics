import type { BoatCollider, Fin, Propeller, Vec3 } from 'webgpu-water-physics';
import type { BoatType } from './boats';

/** Radians to each side. A rudder that turns further mostly brakes. */
const LARGEST_ANGLE = 0.6;
/** Under the end of the hull, relative to the boat's length. */
const STERN = 0.44;
/** Metres from there to the propeller of an outboard motor. */
const OUTBOARD_GAP = 0.08;
/** Metres from the propeller to what is behind it. */
const RUDDER_GAP = 0.18;
/**
 * Below the middle of the boat, relative to its height. Just under the keel, because a moving hull
 * leaves a hollow behind it. A propeller that is higher ends up in there and draws air.
 */
const DRAFT = 0.6;
/** Between the middle and each of two propellers, relative to the boat's width. */
const APART = 0.22;
/** Share of the thrust with which two of them turn a boat that is not under way. */
const TURNING_POWER = 0.4;
/** Radians that the shaft slopes. This way it also lifts the stern, or the bow would rise too far. */
const SHAFT_SLOPE = 0.25;
/** Upright and along the boat. */
const SIDEWAYS: Vec3 = [0, 0, 1];

/** The engine and the rudder of one boat. */
export interface Controls {
  /**
   * `power` is relative to the normal thrust, and negative in reverse. `rudder` goes from -1, hard to
   * the right, to 1.
   */
  set(power: number, rudder: number): void;
}

/** Puts propellers and what steers them under the stern of a boat, and a keel in the middle. */
export function installMachinery(boat: BoatCollider, type: BoatType): Controls {
  const [length, height, width] = boat.size;
  const isOutboard = type.steering === 'outboard';
  // An outboard motor hangs behind the hull.
  const gap = isOutboard ? OUTBOARD_GAP : 0;
  const sides = type.propellers === 1 ? [0] : [-APART * width, APART * width];
  const astern = (distance: number, side: number): Vec3 => [
    -STERN * length - distance,
    -DRAFT * height,
    side,
  ];

  const propellers = sides.map((side): Propeller => ({
    position: astern(gap, side),
    radius: type.propellerRadius,
    thrust: 0,
    direction: shaftTowards(0),
    mount: isOutboard ? 'outboard' : 'shaft',
  }));
  const rudders = (isOutboard ? [] : sides).map((side): Fin => ({
    position: astern(RUDDER_GAP, side),
    normal: SIDEWAYS,
    area: type.rudderArea / sides.length,
  }));
  const keel: Fin = {
    position: [0, -0.32 * height, 0],
    normal: SIDEWAYS,
    area: type.keelArea,
  };
  boat.propellers = propellers;
  boat.fins = [keel, ...rudders];

  return {
    set(power, side) {
      const angle = side * LARGEST_ANGLE;
      // With little power, two propellers work against each other to turn the boat on the spot.
      const spare = TURNING_POWER * Math.max(1 - Math.abs(power) / TURNING_POWER, 0);
      for (const propeller of propellers) {
        const share = power + side * spare * Math.sign(propeller.position[2]);
        propeller.thrust = (share * type.thrust) / propellers.length;
        if (isOutboard) propeller.direction = shaftTowards(angle);
      }
      for (const rudder of rudders) rudder.normal = [-Math.sin(angle), 0, Math.cos(angle)];
    },
  };
}

/** The way the propeller pushes, turned by `angle` to steer. */
function shaftTowards(angle: number): Vec3 {
  const level = Math.cos(SHAFT_SLOPE);
  return [level * Math.cos(angle), Math.sin(SHAFT_SLOPE), level * Math.sin(angle)];
}

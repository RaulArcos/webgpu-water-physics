import {
  rotateVector,
  type BoatCollider,
  type SphereCollider,
  type Vec3,
} from 'webgpu-water-physics';

/** N/m. A slack chain and a hard fender. */
const CHAIN = 8;
const FENDER = 400;

export function createBuoy(position: Vec3): SphereCollider {
  return { shape: 'sphere', position, radius: 0.16, density: 300, color: '#e8b13a' };
}

/**
 * Keeps a buoy near its anchor and out of the boat. The engine lets solids pass through each other,
 * so the boat has to push the buoy aside here.
 */
export function holdBuoy(buoy: SphereCollider, anchor: Vec3, boat: BoatCollider): void {
  const [x, , z] = buoy.position;
  let forceX = (anchor[0] - x) * CHAIN;
  let forceZ = (anchor[2] - z) * CHAIN;

  // Seen from above, the boat is a line with rounded ends.
  const [length, , width] = boat.size;
  const [bowX, , bowZ] = rotateVector(boat.rotation ?? [0, 0, 0, 1], [1, 0, 0]);
  const reach = (length - width) / 2;
  const fromBoatX = x - boat.position[0];
  const fromBoatZ = z - boat.position[2];
  const along = Math.min(Math.max(fromBoatX * bowX + fromBoatZ * bowZ, -reach), reach);
  const awayX = fromBoatX - bowX * along;
  const awayZ = fromBoatZ - bowZ * along;
  const distance = Math.hypot(awayX, awayZ);
  const overlap = width / 2 + buoy.radius - distance;
  if (overlap > 0 && distance > 0) {
    forceX += (awayX / distance) * overlap * FENDER;
    forceZ += (awayZ / distance) * overlap * FENDER;
  }
  buoy.force = [forceX, 0, forceZ];
}

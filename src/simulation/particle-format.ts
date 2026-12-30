import { defineStruct } from '../gpu/struct';
import { PARTICLES_PER_CELL } from './config';

/** What shaders work with, however the particles are stored. */
const ParticleLayout = defineStruct('Particle', {
  position: 'vec3f',
  /** Particles per cell around this one. */
  density: 'f32',
  velocity: 'vec3f',
  /** Place in the order in which particles were added. Sorting moves particles, but not this. */
  id: 'u32',
  /** Local velocity gradient (the APIC "C" matrix). */
  affine: 'mat3x3f',
  /** How the gradient changes: the parts of the velocity that grow with xy, yz and zx. Zero without `HAS_TWIST`. */
  twist: 'mat3x3f',
});

/** Bytes in one row of a particle. */
export const ROW_BYTES = 16;

/**
 * How particles are laid out in their buffer.
 *
 * Each particle has a few rows of 16 bytes. The buffer holds the first row of all particles, then the
 * second row of all particles, and so on. Most shaders need only the first one or two, and memory is
 * what they wait for.
 *
 * - Row 0: position, then density. The last 4 bytes depend on the format.
 * - Row 1: velocity, then id.
 * - The next one or three: velocity gradient.
 * - The last, only with `keepSwirls`: twist.
 */
export interface ParticleFormat {
  readonly rows: number;
  /** Particles that the buffer has room for, which is also the distance between rows. */
  readonly capacity: number;
  /** The last 4 bytes of row 0 in undisturbed water. */
  readonly densityAtRest: number;
  /** Reads the density from those bytes. */
  readonly readDensity: (bits: number) => number;
  /**
   * Needs `var<storage> particles: array<ParticleRow>`. Declares `loadParticle(index)`, and
   * `particlePosition`, `particleVelocity` and `particleDensity` to read only that.
   */
  readonly wgsl: string;
  /** Declares `storeParticle(index, particle)`, which leaves the id alone, and `placeParticle`. */
  readonly storeWgsl: string;
}

const sharedWgsl = (rows: number, capacity: number, hasTwist: boolean) => `
${ParticleLayout.wgsl}
alias ParticleRow = vec4u;
// From one row of a particle to the next.
const ROW = ${capacity}u;
const PARTICLE_ROWS = ${rows}u;
const HAS_TWIST = ${hasTwist};
const TWIST_ROW = ROW * (PARTICLE_ROWS - 1u);
fn particlePosition(index: u32) -> vec3f { return bitcast<vec3f>(particles[index].xyz); }
fn particleVelocity(index: u32) -> vec3f { return bitcast<vec3f>(particles[ROW + index].xyz); }
fn particleId(index: u32) -> u32 { return particles[ROW + index].w; }
// Has no place in the water right now, because there is land. See move-window.wgsl.
fn isParked(index: u32) -> bool { return particlePosition(index).y < 0.0; }
// The largest number, and the others relative to it in 8 bits. That is enough for a small correction.
fn loadTwist(index: u32) -> mat3x3f {
  if (!HAS_TWIST) {
    return mat3x3f();
  }
  let packed = particles[TWIST_ROW + index];
  return bitcast<f32>(packed.w) * mat3x3f(
    unpack4x8snorm(packed.x).xyz,
    unpack4x8snorm(packed.y).xyz,
    unpack4x8snorm(packed.z).xyz,
  );
}
`;

const sharedStoreWgsl = `
fn storeTwist(index: u32, twist: mat3x3f) {
  if (!HAS_TWIST) {
    return;
  }
  let sizes = max(max(abs(twist[0]), abs(twist[1])), abs(twist[2]));
  let largest = max(max(sizes.x, sizes.y), max(sizes.z, 1e-12));
  particles[TWIST_ROW + index] = vec4u(
    pack4x8snorm(vec4f(twist[0] / largest, 0.0)),
    pack4x8snorm(vec4f(twist[1] / largest, 0.0)),
    pack4x8snorm(vec4f(twist[2] / largest, 0.0)),
    bitcast<u32>(largest),
  );
}
fn placeParticle(index: u32, position: vec3f) {
  let bits = bitcast<vec3u>(position);
  particles[index].x = bits.x;
  particles[index].y = bits.y;
  particles[index].z = bits.z;
}
fn storeVelocity(index: u32, velocity: vec3f) {
  let bits = bitcast<vec3u>(velocity);
  particles[ROW + index].x = bits.x;
  particles[ROW + index].y = bits.y;
  particles[ROW + index].z = bits.z;
}
`;

/** Everything in 32 bit floats, in 80 bytes. */
const full = (capacity: number, hasTwist: boolean): ParticleFormat => ({
  rows: hasTwist ? 6 : 5,
  capacity,
  densityAtRest: new Uint32Array(new Float32Array([PARTICLES_PER_CELL]).buffer)[0]!,
  readDensity: (bits) => new Float32Array(new Uint32Array([bits]).buffer)[0]!,
  wgsl: `${sharedWgsl(hasTwist ? 6 : 5, capacity, hasTwist)}
fn particleDensity(index: u32) -> f32 { return bitcast<f32>(particles[index].w); }
fn loadParticle(index: u32) -> Particle {
  let affine = mat3x3f(
    bitcast<vec3f>(particles[2u * ROW + index].xyz),
    bitcast<vec3f>(particles[3u * ROW + index].xyz),
    bitcast<vec3f>(particles[4u * ROW + index].xyz),
  );
  return Particle(
    particlePosition(index),
    particleDensity(index),
    particleVelocity(index),
    particleId(index),
    affine,
    loadTwist(index),
  );
}
`,
  storeWgsl: `${sharedStoreWgsl}
fn storeParticle(index: u32, item: Particle) {
  particles[index] = bitcast<vec4u>(vec4f(item.position, item.density));
  storeVelocity(index, item.velocity);
  storeTwist(index, item.twist);
  particles[2u * ROW + index] = bitcast<vec4u>(vec4f(item.affine[0], 0.0));
  particles[3u * ROW + index] = bitcast<vec4u>(vec4f(item.affine[1], 0.0));
  particles[4u * ROW + index] = bitcast<vec4u>(vec4f(item.affine[2], 0.0));
}
`,
});

/** The same in 48 bytes. Density and gradient are 16 bit floats. */
const compact = (capacity: number, hasTwist: boolean): ParticleFormat => ({
  rows: hasTwist ? 4 : 3,
  capacity,
  densityAtRest: 0,
  readDensity: (bits) => PARTICLES_PER_CELL + new Float16Array(new Uint32Array([bits]).buffer)[0]!,
  wgsl: `${sharedWgsl(hasTwist ? 4 : 3, capacity, hasTwist)}
// Gradients are tiny, and 16 bit floats lose precision close to zero.
const GRADIENT_SCALE = 1024.0;
// For the same reason the density is counted from the one at rest. Rounding it would push still water around.
const REST = ${PARTICLES_PER_CELL}.0;
fn particleDensity(index: u32) -> f32 { return REST + unpack2x16float(particles[index].w).x; }
fn loadParticle(index: u32) -> Particle {
  let first = unpack2x16float(particles[index].w);
  let packed = particles[2u * ROW + index];
  let a = unpack2x16float(packed.x);
  let b = unpack2x16float(packed.y);
  let c = unpack2x16float(packed.z);
  let d = unpack2x16float(packed.w);
  let affine = mat3x3f(first.y, a.x, a.y, b.x, b.y, c.x, c.y, d.x, d.y) * (1.0 / GRADIENT_SCALE);
  return Particle(
    particlePosition(index),
    REST + first.x,
    particleVelocity(index),
    particleId(index),
    affine,
    loadTwist(index),
  );
}
`,
  storeWgsl: `${sharedStoreWgsl}
fn storeParticle(index: u32, item: Particle) {
  let m = item.affine * GRADIENT_SCALE;
  let densityAndGradient = pack2x16float(vec2f(item.density - REST, m[0].x));
  particles[index] = vec4u(bitcast<vec3u>(item.position), densityAndGradient);
  storeVelocity(index, item.velocity);
  storeTwist(index, item.twist);
  particles[2u * ROW + index] = vec4u(
    pack2x16float(m[0].yz),
    pack2x16float(m[1].xy),
    pack2x16float(vec2f(m[1].z, m[2].x)),
    pack2x16float(m[2].yz),
  );
}
`,
});

export function particleFormat(
  isCompact: boolean,
  capacity: number,
  hasTwist = false,
): ParticleFormat {
  return isCompact ? compact(capacity, hasTwist) : full(capacity, hasTwist);
}

/** Bytes that all particles take together. */
export function particleBytes({ rows, capacity }: ParticleFormat): number {
  return rows * capacity * ROW_BYTES;
}

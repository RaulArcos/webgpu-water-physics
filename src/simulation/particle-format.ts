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
 * - The rest: velocity gradient.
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

const sharedWgsl = (rows: number, capacity: number) => `
${ParticleLayout.wgsl}
alias ParticleRow = vec4u;
// From one row of a particle to the next.
const ROW = ${capacity}u;
const PARTICLE_ROWS = ${rows}u;
fn particlePosition(index: u32) -> vec3f { return bitcast<vec3f>(particles[index].xyz); }
fn particleVelocity(index: u32) -> vec3f { return bitcast<vec3f>(particles[ROW + index].xyz); }
fn particleId(index: u32) -> u32 { return particles[ROW + index].w; }
// Has no place in the water right now, because there is land. See move-window.wgsl.
fn isParked(index: u32) -> bool { return particlePosition(index).y < 0.0; }
`;

const sharedStoreWgsl = `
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
const full = (capacity: number): ParticleFormat => ({
  rows: 5,
  capacity,
  densityAtRest: new Uint32Array(new Float32Array([PARTICLES_PER_CELL]).buffer)[0]!,
  readDensity: (bits) => new Float32Array(new Uint32Array([bits]).buffer)[0]!,
  wgsl: `${sharedWgsl(5, capacity)}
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
  );
}
`,
  storeWgsl: `${sharedStoreWgsl}
fn storeParticle(index: u32, item: Particle) {
  particles[index] = bitcast<vec4u>(vec4f(item.position, item.density));
  storeVelocity(index, item.velocity);
  particles[2u * ROW + index] = bitcast<vec4u>(vec4f(item.affine[0], 0.0));
  particles[3u * ROW + index] = bitcast<vec4u>(vec4f(item.affine[1], 0.0));
  particles[4u * ROW + index] = bitcast<vec4u>(vec4f(item.affine[2], 0.0));
}
`,
});

/** The same in 48 bytes. Density and gradient are 16 bit floats. */
const compact = (capacity: number): ParticleFormat => ({
  rows: 3,
  capacity,
  densityAtRest: halfFloat(PARTICLES_PER_CELL),
  readDensity: (bits) => new Float16Array(new Uint32Array([bits]).buffer)[0]!,
  wgsl: `${sharedWgsl(3, capacity)}
// Gradients are tiny, and 16 bit floats lose precision close to zero.
const GRADIENT_SCALE = 1024.0;
fn particleDensity(index: u32) -> f32 { return unpack2x16float(particles[index].w).x; }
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
    first.x,
    particleVelocity(index),
    particleId(index),
    affine,
  );
}
`,
  storeWgsl: `${sharedStoreWgsl}
fn storeParticle(index: u32, item: Particle) {
  let m = item.affine * GRADIENT_SCALE;
  let densityAndGradient = pack2x16float(vec2f(item.density, m[0].x));
  particles[index] = vec4u(bitcast<vec3u>(item.position), densityAndGradient);
  storeVelocity(index, item.velocity);
  particles[2u * ROW + index] = vec4u(
    pack2x16float(m[0].yz),
    pack2x16float(m[1].xy),
    pack2x16float(vec2f(m[1].z, m[2].x)),
    pack2x16float(m[2].yz),
  );
}
`,
});

export function particleFormat(isCompact: boolean, capacity: number): ParticleFormat {
  return isCompact ? compact(capacity) : full(capacity);
}

/** Bytes that all particles take together. */
export function particleBytes({ rows, capacity }: ParticleFormat): number {
  return rows * capacity * ROW_BYTES;
}

/** Bits of a 16 bit float, for ordinary positive values. */
function halfFloat(value: number): number {
  const exponent = Math.floor(Math.log2(value));
  const fraction = Math.round((value / 2 ** exponent - 1) * 1024);
  return ((exponent + 15) << 10) + fraction;
}

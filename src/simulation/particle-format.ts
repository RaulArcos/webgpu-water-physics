import { defineStruct, loadFunction, storeFunction, type StructLayout } from '../gpu/struct';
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

/** The same in 48 bytes instead of 80. Density and gradient are 16 bit floats. */
const CompactLayout = defineStruct('CompactParticle', {
  position: 'vec3f',
  id: 'u32',
  velocity: 'vec3f',
  densityAndGradient: 'u32',
  gradient: 'vec4u',
});

/** How particles are laid out in their buffer. */
export interface ParticleFormat {
  /** Bytes per particle. */
  readonly size: number;
  /** Byte offsets of the members that both formats store in full. */
  readonly offsets: Readonly<Record<'position' | 'velocity' | 'id', number>>;
  /** Byte offset of the density, and its bits for undisturbed water. */
  readonly density: { readonly offset: number; readonly atRest: number };
  /**
   * Needs `var<storage> particles: array<StoredParticle>`. Declares `loadParticle(index)`, and
   * `particlePosition`, `particleVelocity` and `particleDensity` to read only that.
   */
  readonly wgsl: string;
  /** Declares `storeParticle(index, particle)`. */
  readonly storeWgsl: string;
}

const accessors = (stored: StructLayout, density: string) => `
alias StoredParticle = ${stored.name};
fn particlePosition(index: u32) -> vec3f { return particles[index].position; }
fn particleVelocity(index: u32) -> vec3f { return particles[index].velocity; }
fn particleDensity(index: u32) -> f32 { return ${density}; }
`;

const FULL: ParticleFormat = {
  size: ParticleLayout.size,
  offsets: ParticleLayout.offsets,
  density: {
    offset: ParticleLayout.offsets.density,
    atRest: new Uint32Array(new Float32Array([PARTICLES_PER_CELL]).buffer)[0]!,
  },
  wgsl:
    ParticleLayout.wgsl +
    accessors(ParticleLayout, 'particles[index].density') +
    loadFunction(ParticleLayout, 'particles'),
  storeWgsl: storeFunction(ParticleLayout, 'particles'),
};

const COMPACT: ParticleFormat = {
  size: CompactLayout.size,
  offsets: CompactLayout.offsets,
  density: {
    offset: CompactLayout.offsets.densityAndGradient,
    atRest: halfFloat(PARTICLES_PER_CELL),
  },
  wgsl: `${ParticleLayout.wgsl}${CompactLayout.wgsl}
// Gradients are tiny, and 16 bit floats lose precision close to zero.
const GRADIENT_SCALE = 1024.0;
${accessors(CompactLayout, 'unpack2x16float(particles[index].densityAndGradient).x')}
fn loadParticle(index: u32) -> Particle {
  let first = unpack2x16float(particles[index].densityAndGradient);
  let packed = particles[index].gradient;
  let a = unpack2x16float(packed.x);
  let b = unpack2x16float(packed.y);
  let c = unpack2x16float(packed.z);
  let d = unpack2x16float(packed.w);
  let affine = mat3x3f(first.y, a.x, a.y, b.x, b.y, c.x, c.y, d.x, d.y) * (1.0 / GRADIENT_SCALE);
  return Particle(
    particles[index].position,
    first.x,
    particles[index].velocity,
    particles[index].id,
    affine,
  );
}
`,
  storeWgsl: `
fn storeParticle(index: u32, item: Particle) {
  let m = item.affine * GRADIENT_SCALE;
  particles[index].position = item.position;
  particles[index].id = item.id;
  particles[index].velocity = item.velocity;
  particles[index].densityAndGradient = pack2x16float(vec2f(item.density, m[0].x));
  particles[index].gradient = vec4u(
    pack2x16float(m[0].yz),
    pack2x16float(m[1].xy),
    pack2x16float(vec2f(m[1].z, m[2].x)),
    pack2x16float(m[2].yz),
  );
}
`,
};

export function particleFormat(isCompact: boolean): ParticleFormat {
  return isCompact ? COMPACT : FULL;
}

/** Bits of a 16 bit float, for ordinary positive values. */
function halfFloat(value: number): number {
  const exponent = Math.floor(Math.log2(value));
  const fraction = Math.round((value / 2 ** exponent - 1) * 1024);
  return ((exponent + 15) << 10) + fraction;
}

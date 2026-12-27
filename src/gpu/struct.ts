/**
 * Describes structs shared between TypeScript and WGSL.
 *
 * The layout is written once, here in TypeScript. The WGSL declaration is generated from it and
 * the byte offsets follow the WGSL alignment rules, so both sides always agree.
 */

const TYPES = {
  f32: { size: 4, align: 4 },
  u32: { size: 4, align: 4 },
  vec2f: { size: 8, align: 8 },
  vec3f: { size: 12, align: 16 },
  vec2u: { size: 8, align: 8 },
  vec2i: { size: 8, align: 8 },
  vec3u: { size: 12, align: 16 },
  vec3i: { size: 12, align: 16 },
  vec4f: { size: 16, align: 16 },
  vec4u: { size: 16, align: 16 },
  mat3x3f: { size: 48, align: 16 },
  mat4x4f: { size: 64, align: 16 },
} as const;

type FieldType = keyof typeof TYPES;
const INTEGERS: ReadonlySet<FieldType> = new Set([
  'u32',
  'vec2u',
  'vec2i',
  'vec3u',
  'vec3i',
  'vec4u',
]);
type Fields = Readonly<Record<string, FieldType>>;

export interface StructLayout<F extends Fields = Fields> {
  readonly name: string;
  readonly fields: F;
  readonly offsets: Readonly<Record<keyof F, number>>;
  /** Size in bytes, including trailing padding. Also the stride inside an array. */
  readonly size: number;
  /** The matching WGSL struct declaration. */
  readonly wgsl: string;
}

const alignUp = (value: number, alignment: number) => Math.ceil(value / alignment) * alignment;

export function defineStruct<const F extends Fields>(name: string, fields: F): StructLayout<F> {
  const offsets: Record<string, number> = {};
  const members: string[] = [];
  let cursor = 0;
  // Uniform arrays need a stride that is a multiple of 16.
  const structAlign = 16;

  for (const [field, type] of Object.entries(fields)) {
    const { size, align } = TYPES[type];
    cursor = alignUp(cursor, align);
    offsets[field] = cursor;
    // Aligning the first member aligns the whole struct.
    members.push(`  ${members.length === 0 ? `@align(${structAlign}) ` : ''}${field}: ${type},`);
    cursor += size;
  }

  return {
    name,
    fields,
    offsets: offsets as Record<keyof F, number>,
    size: alignUp(cursor, structAlign),
    wgsl: `struct ${name} {\n${members.join('\n')}\n}\n`,
  };
}

/**
 * WGSL for `load<Name>(index)`, which reads one struct from the storage array called `array`.
 *
 * It copies member by member, because the drivers of Qualcomm Adreno GPUs, found in most Android
 * phones, get some copies of whole structs in storage buffers wrong or fail to build the shader.
 * Never write `array[index]` for a whole struct.
 */
export function loadFunction({ name, fields }: StructLayout, array: string): string {
  const lines = Object.keys(fields).map((field) => `  item.${field} = ${array}[index].${field};\n`);
  return `fn load${name}(index: u32) -> ${name} {\n  var item: ${name};\n${lines.join('')}  return item;\n}\n`;
}

/** WGSL for `store<Name>(index, item)`, the counterpart of `loadFunction`. */
export function storeFunction({ name, fields }: StructLayout, array: string): string {
  const lines = Object.keys(fields).map((field) => `  ${array}[index].${field} = item.${field};\n`);
  return `fn store${name}(index: u32, item: ${name}) {\n${lines.join('')}}\n`;
}

/** CPU-side storage for one or more structs, ready to upload with `writeBuffer`. */
export class StructArray<F extends Fields> {
  readonly data: ArrayBuffer;
  readonly #floats: Float32Array;
  readonly #uints: Uint32Array;

  constructor(
    readonly layout: StructLayout<F>,
    readonly length = 1,
  ) {
    this.data = new ArrayBuffer(layout.size * length);
    this.#floats = new Float32Array(this.data);
    this.#uints = new Uint32Array(this.data);
  }

  set(index: number, values: Partial<Record<keyof F, number | ArrayLike<number>>>): void {
    if (index < 0 || index >= this.length) throw new RangeError(`Struct index ${index} is invalid`);
    for (const key of Object.keys(values) as (keyof F)[]) {
      const value = values[key];
      const type = this.layout.fields[key];
      if (value === undefined || type === undefined) continue;
      // Negative integers wrap around to the same bits.
      const target = INTEGERS.has(type) ? this.#uints : this.#floats;
      const offset = (index * this.layout.size + this.layout.offsets[key]) / 4;
      if (typeof value === 'number') target[offset] = value;
      else target.set(value, offset);
    }
  }
}

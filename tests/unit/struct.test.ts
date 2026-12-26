import { describe, expect, it } from 'vitest';
import { defineStruct, loadFunction, storeFunction, StructArray } from '../../src/gpu/struct';

describe('defineStruct', () => {
  it('follows the WGSL alignment rules', () => {
    const layout = defineStruct('Example', {
      flag: 'u32',
      direction: 'vec3f',
      strength: 'f32',
      transform: 'mat3x3f',
      last: 'f32',
    });
    expect(layout.offsets).toEqual({
      flag: 0,
      direction: 16,
      strength: 28,
      transform: 32,
      last: 80,
    });
    expect(layout.size).toBe(96);
  });

  it('generates the matching WGSL declaration', () => {
    const { wgsl } = defineStruct('Pair', { a: 'vec3f', b: 'u32' });
    expect(wgsl).toBe('struct Pair {\n  @align(16) a: vec3f,\n  b: u32,\n}\n');
  });
});

describe('StructArray', () => {
  const layout = defineStruct('Item', { position: 'vec3f', id: 'u32' });

  it('writes each field at its offset', () => {
    const items = new StructArray(layout, 2);
    items.set(1, { position: [1, 2, 3], id: 7 });
    expect([...new Float32Array(items.data, 16, 3)]).toEqual([1, 2, 3]);
    expect(new Uint32Array(items.data)[7]).toBe(7);
  });

  it('leaves other fields alone', () => {
    const items = new StructArray(layout);
    items.set(0, { id: 7 });
    items.set(0, { position: [1, 2, 3] });
    expect(new Uint32Array(items.data)[3]).toBe(7);
  });

  it('rejects an index outside the array', () => {
    expect(() => new StructArray(layout, 2).set(2, { id: 1 })).toThrow(RangeError);
  });
});

describe('loadFunction and storeFunction', () => {
  const layout = defineStruct('Thing', { position: 'vec3f', size: 'f32' });

  it('copy every member on its own', () => {
    const load = loadFunction(layout, 'things');
    const store = storeFunction(layout, 'things');
    for (const field of ['position', 'size']) {
      expect(load).toContain(`item.${field} = things[index].${field};`);
      expect(store).toContain(`things[index].${field} = item.${field};`);
    }
  });
});

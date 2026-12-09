import { describe, expect, it } from 'vitest';
import { deriveSeed, seed32, seedFromName } from './index.ts';

const root = seedFromName('amber-hollow');

describe('deriveSeed', () => {
  it('returns the parent for an empty path', () => {
    expect(deriveSeed(root)).toBe(root);
  });

  it('composes: one call with a path equals nested calls', () => {
    expect(deriveSeed(root, 'tavu-mirel', 4821, -112)).toBe(
      deriveSeed(deriveSeed(deriveSeed(root, 'tavu-mirel'), 4821), -112),
    );
  });

  it('depends on order and on the type of each element', () => {
    expect(deriveSeed(root, 1, 2)).not.toBe(deriveSeed(root, 2, 1));
    expect(deriveSeed(root, 5)).not.toBe(deriveSeed(root, '5'));
    expect(deriveSeed(root, -1)).not.toBe(deriveSeed(root, 1));
  });

  it('stays in [0, 2^64)', () => {
    for (let i = -50; i < 50; i++) {
      const s = deriveSeed(root, i);
      expect(s >= 0n && s < 1n << 64n).toBe(true);
    }
  });

  it('gives distinct seeds over a 256 x 256 tile grid', () => {
    const seen = new Set<bigint>();
    for (let x = -128; x < 128; x++)
      for (let y = -128; y < 128; y++) seen.add(deriveSeed(root, x, y));
    expect(seen.size).toBe(256 * 256);
  });

  it('rejects numbers that are not safe integers', () => {
    expect(() => deriveSeed(root, 0.5)).toThrow(RangeError);
    expect(() => deriveSeed(root, Number.NaN)).toThrow(RangeError);
    expect(() => deriveSeed(root, 2 ** 60)).toThrow(RangeError);
  });
});

describe('seedFromName', () => {
  it('hashes the exact string it is given', () => {
    expect(seedFromName('Amber-Hollow')).not.toBe(seedFromName('amber-hollow'));
  });
});

describe('seed32', () => {
  it('folds hi xor lo into a uint32', () => {
    expect(seed32(0x0000000100000002n)).toBe(3);
    expect(seed32(0xffffffff00000000n)).toBe(0xffffffff);
    const v = seed32(root);
    expect(Number.isInteger(v) && v >= 0 && v < 2 ** 32).toBe(true);
  });

  it('rejects non-string names and non-bigint seeds with RangeError (#2053)', () => {
    expect(() => seedFromName(null as unknown as string)).toThrow(RangeError);
    expect(() => seedFromName(undefined as unknown as string)).toThrow(RangeError);
    expect(() => deriveSeed(123 as unknown as bigint, 'a')).toThrow(RangeError);
    expect(() => seed32(null as unknown as bigint)).toThrow(RangeError);
  });
});

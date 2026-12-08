import { hash2, Pcg32 } from '@arcward/rng';
import { describe, expect, it } from 'vitest';
import { hashLane, hashSeed, hashY } from './hash.ts';

describe('split lattice hash', () => {
  it('equals hash2 from @arcward/rng bit for bit', () => {
    const r = new Pcg32(5n);
    const edge = [0, 1, -1, 2147483647, -2147483648];
    for (let i = 0; i < 100000; i++) {
      const s = i < 25 ? (edge[i % 5] as number) : r.nextU32() | 0;
      const x = i < 25 ? (edge[Math.floor(i / 5)] as number) : r.nextU32() | 0;
      const y = r.nextU32() | 0;
      expect(hashY(hashLane(hashSeed(s), x), y)).toBe(hash2(s, x, y));
    }
  });
});

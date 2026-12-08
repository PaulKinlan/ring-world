// The lattice hash, split so a noise cell hashes each column once instead of twice.
//
// hashY(hashLane(hashSeed(seed32), x), y) === hash2(seed32, x, y) from @arcward/rng, bit for
// bit (tested in hash.test.ts). It is xxHash32 over two 32-bit lanes; this copy exists only
// because V8 will not inline four full hash2 calls into each octave of a fractal sum, and a
// call that returns a double allocates. rng stays the definition: if its hash2 changes,
// hash.test.ts fails and this file follows.

const P2 = 0x85eb_ca77;
const P3 = 0xc2b2_ae3d;
const P4 = 0x27d4_eb2f;
const P5 = 0x1656_67b1;

/** The xxHash32 start state for two lanes under seed32. */
export function hashSeed(seed32: number): number {
  return (seed32 + P5 + 8) | 0;
}

/** Feed one int32 lane (the x coordinate) into a hash state. */
export function hashLane(h: number, v: number): number {
  h = (h + Math.imul(v, P3)) | 0;
  h = (h << 17) | (h >>> 15);
  return Math.imul(h, P4);
}

/** Feed the last lane (the y coordinate) and finish: a uint32. */
export function hashY(h: number, y: number): number {
  h = (h + Math.imul(y, P3)) | 0;
  h = (h << 17) | (h >>> 15);
  h = Math.imul(h, P4);
  h ^= h >>> 15;
  h = Math.imul(h, P2);
  h ^= h >>> 13;
  h = Math.imul(h, P3);
  h ^= h >>> 16;
  return h >>> 0;
}

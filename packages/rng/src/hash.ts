// Fast 32-bit lattice hashes for noise and placement. Integer maths with Math.imul only,
// so every engine gives the same bits. This is xxHash32 specialised to one, two or three
// 32-bit lanes (the "remaining 4 bytes" path), followed by its avalanche.

const P2 = 0x85eb_ca77;
const P3 = 0xc2b2_ae3d;
const P4 = 0x27d4_eb2f;
const P5 = 0x1656_67b1;

function lane(h: number, v: number): number {
  h = (h + Math.imul(v, P3)) | 0;
  h = (h << 17) | (h >>> 15);
  return Math.imul(h, P4);
}

function avalanche(h: number): number {
  h ^= h >>> 15;
  h = Math.imul(h, P2);
  h ^= h >>> 13;
  h = Math.imul(h, P3);
  h ^= h >>> 16;
  return h >>> 0;
}

/** Hash of int32 lattice point (x, y) under `seed32`. Returns a uint32. */
export function hash2(seed32: number, x: number, y: number): number {
  let h = (seed32 + P5 + 8) | 0;
  h = lane(h, x);
  h = lane(h, y);
  return avalanche(h);
}

/** Hash of int32 lattice point (x, y, z) under `seed32`. Returns a uint32. */
export function hash3(seed32: number, x: number, y: number, z: number): number {
  let h = (seed32 + P5 + 12) | 0;
  h = lane(h, x);
  h = lane(h, y);
  h = lane(h, z);
  return avalanche(h);
}

const INV_2_32 = 1 / 0x1_0000_0000;

/** uint32 -> [0, 1) as h / 2^32. Exact: every result is a multiple of 2^-32. */
export function toUnit(h: number): number {
  return (h >>> 0) * INV_2_32;
}

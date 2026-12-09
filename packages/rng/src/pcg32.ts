// PCG32 (XSH RR 64/32, O'Neill 2014) seeded random streams. The 64-bit LCG state is kept
// as two uint32 halves, so stepping needs no BigInt; BigInt is touched only when seeding.
import type { Seed } from '@arcward/core';
import { mix64 } from './seed.ts';

// LCG multiplier 6364136223846793005 = 0x5851f42d_4c957f2d.
const MUL_HI = 0x5851_f42d;
const MUL_LO = 0x4c95_7f2d;
const MUL_LO_0 = MUL_LO & 0xffff;
const MUL_LO_1 = MUL_LO >>> 16;
/** Picks the stream (increment) from the seed, so nearby seeds also get different streams. */
const STREAM_TAG = 0xda94_2042_e4dd_58b5n;
const INV_2_32 = 1 / 0x1_0000_0000;

export class Pcg32 {
  #hi = 0;
  #lo = 0;
  #incHi = 0;
  #incLo = 1;

  /** A stream for `seed`: PCG32 with initstate = seed and initseq = mix64(seed ^ tag). */
  constructor(seed: Seed) {
    if (typeof seed !== 'bigint') {
      throw new RangeError('Pcg32: seed must be a bigint');
    }
    this.#seed(seed, mix64(seed ^ STREAM_TAG));
  }

  /** The reference seeding `pcg32_srandom(initState, initSeq)`, for tests against the C reference. */
  static withStream(initState: bigint, initSeq: bigint): Pcg32 {
    if (typeof initState !== 'bigint' || typeof initSeq !== 'bigint') {
      throw new RangeError('Pcg32.withStream: initState and initSeq must be bigints');
    }
    const r = new Pcg32(0n);
    r.#seed(initState, initSeq);
    return r;
  }

  #seed(initState: bigint, initSeq: bigint): void {
    const inc = BigInt.asUintN(64, (initSeq << 1n) | 1n);
    this.#incHi = Number(inc >> 32n);
    this.#incLo = Number(inc & 0xffff_ffffn);
    this.#hi = 0;
    this.#lo = 0;
    this.#step();
    const s = BigInt.asUintN(64, ((BigInt(this.#hi) << 32n) | BigInt(this.#lo)) + initState);
    this.#hi = Number(s >> 32n);
    this.#lo = Number(s & 0xffff_ffffn);
    this.#step();
  }

  /** state = state * MUL + inc (mod 2^64), in uint32 halves. */
  #step(): void {
    const hi = this.#hi;
    const lo = this.#lo;
    // lo * MUL_LO as a full 64-bit product, from 16-bit limbs (each partial < 2^32).
    const a0 = lo & 0xffff;
    const a1 = lo >>> 16;
    const p00 = a0 * MUL_LO_0;
    const p01 = a0 * MUL_LO_1;
    const p10 = a1 * MUL_LO_0;
    const mid = (p00 >>> 16) + (p01 & 0xffff) + (p10 & 0xffff);
    const prodLo = (((mid & 0xffff) << 16) | (p00 & 0xffff)) >>> 0;
    const prodHi = (mid >>> 16) + (p01 >>> 16) + (p10 >>> 16) + a1 * MUL_LO_1;
    // The cross terms only reach the high word, so 32-bit wrapping multiplies are enough.
    const newHi = prodHi + Math.imul(lo, MUL_HI) + Math.imul(hi, MUL_LO);
    const sumLo = prodLo + this.#incLo;
    this.#lo = sumLo >>> 0;
    this.#hi = (newHi + this.#incHi + (sumLo > 0xffff_ffff ? 1 : 0)) >>> 0;
  }

  /** The next uint32. */
  nextU32(): number {
    const hi = this.#hi;
    const lo = this.#lo;
    this.#step();
    // xorshifted = ((old >> 18) ^ old) >> 27, truncated to 32 bits; rot = old >> 59.
    const xHi = hi ^ (hi >>> 18);
    const xLo = lo ^ ((lo >>> 18) | (hi << 14));
    const xs = ((xLo >>> 27) | (xHi << 5)) >>> 0;
    const rot = hi >>> 27;
    return ((xs >>> rot) | (xs << (-rot & 31))) >>> 0;
  }

  /** A float in [0, 1): nextU32() / 2^32. */
  nextFloat(): number {
    return this.nextU32() * INV_2_32;
  }

  /** A float in [lo, hi). */
  range(lo: number, hi: number): number {
    const u = this.nextFloat();
    const span = hi - lo;
    if (Number.isFinite(span)) return lo + span * u;
    if (Number.isNaN(lo) || Number.isNaN(hi)) return Number.NaN;
    if (lo === hi || u === 0) return lo;
    return lo * (1 - u) + hi * u;
  }

  /** A uniformly chosen element of a non-empty array (floor(u32 * n / 2^32): bias under n / 2^32). */
  pick<T>(xs: readonly T[]): T {
    if (
      !xs ||
      typeof xs.length !== 'number' ||
      !Number.isSafeInteger(xs.length) ||
      xs.length <= 0
    ) {
      throw new RangeError('Pcg32.pick: empty array');
    }
    return xs[Math.floor(this.nextU32() * INV_2_32 * xs.length)] as T;
  }
}

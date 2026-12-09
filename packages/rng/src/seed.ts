// Seeds for the seed tree: universe -> ring -> province -> tile -> feature.
// BigInt is used here only, once per derived seed, never per sample (plan section 3).
import type { Seed } from '@arcward/core';
import { fnv1a64, join64, utf8Bytes } from './fnv.ts';

const MASK64 = 0xffff_ffff_ffff_ffffn;
/** splitmix64 increment (2^64 / golden ratio). */
const GAMMA = 0x9e37_79b9_7f4a_7c15n;
/** Domain tags so that the path element 5 and the path element "5" give different seeds. */
const TAG_INT = 0x243f_6a88_85a3_08d3n;
const TAG_STR = 0x1319_8a2e_0370_7344n;

/** The splitmix64 finaliser (Stafford variant 13): a bijection on [0, 2^64). */
export function mix64(z: bigint): bigint {
  if (typeof z !== 'bigint') {
    throw new RangeError('mix64: input must be a bigint');
  }
  z &= MASK64;
  z = ((z ^ (z >> 30n)) * 0xbf58_476d_1ce4_e5b9n) & MASK64;
  z = ((z ^ (z >> 27n)) * 0x94d0_49bb_1331_11ebn) & MASK64;
  return z ^ (z >> 31n);
}

/** FNV-1a 64 of the string's UTF-8 bytes, unmixed. */
function fnvString(s: string): bigint {
  const [hi, lo] = fnv1a64(utf8Bytes(s));
  return join64(hi, lo);
}

/**
 * The root seed for a name: 64-bit FNV-1a over its UTF-8 bytes, then the splitmix64
 * finaliser. The caller normalises the name first (task `address`); this function
 * hashes exactly the string it is given.
 */
export function seedFromName(normalisedName: string): Seed {
  if (typeof normalisedName !== 'string') {
    throw new RangeError('seedFromName: name must be a string');
  }
  return mix64(fnvString(normalisedName));
}

function elementKey(el: number | string): bigint {
  if (typeof el === 'string') return mix64(fnvString(el) ^ TAG_STR);
  if (!Number.isSafeInteger(el)) {
    throw new RangeError(`deriveSeed: path element ${el} is not a safe integer`);
  }
  // Negative lattice coordinates wrap to two's complement, so -1 and 2^64 - 1 coincide;
  // both are far outside any real coordinate.
  return mix64(BigInt.asUintN(64, BigInt(el)) ^ TAG_INT);
}

/**
 * A child seed: for each path element in turn, `s = mix64(s + GAMMA + key(element))`.
 * Order matters, and derivation composes:
 * `deriveSeed(p, a, b) === deriveSeed(deriveSeed(p, a), b)`. An empty path returns `parent`.
 * Numbers must be safe integers (tile and feature indices, lattice coordinates).
 */
export function deriveSeed(parent: Seed, ...path: (number | string)[]): Seed {
  if (typeof parent !== 'bigint') {
    throw new RangeError('deriveSeed: parent seed must be a bigint');
  }
  let s = parent & MASK64;
  for (const el of path) {
    s = mix64(s + GAMMA + elementKey(el));
  }
  return s;
}

/** Fold a 64-bit seed to a uint32 (hi xor lo) for per-sample hashing. */
export function seed32(seed: Seed): number {
  if (typeof seed !== 'bigint') {
    throw new RangeError('seed32: seed must be a bigint');
  }
  return Number(BigInt.asUintN(32, (seed ^ (seed >> 32n)) & 0xffff_ffffn));
}

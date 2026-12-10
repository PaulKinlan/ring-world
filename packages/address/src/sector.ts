import { numberToWord, wordToNumber } from './syllables.ts';

/** Sector index along the ring: [0, 2^32). */
export const SECTOR_I_LIMIT = 2 ** 32;
/**
 * Sector index across the ring, counted from the centre line: [-2^15, 2^15). `j = 0`
 * straddles the centre line and positive `j` is toward +u (decision
 * 2026-12-08-sector-grid-geometry).
 */
export const SECTOR_J_MIN = -(2 ** 15);
export const SECTOR_J_LIMIT = 2 ** 15;

// The second word carries zigzag(j): 0, -1, 1, -2, 2 ... become 0, 1, 2, 3, 4 ..., so
// sectors near the centre line get the shortest words.
const ZIGZAG_LIMIT = 2 ** 16;
const zigzag = (j: number): number => (j >= 0 ? 2 * j : -2 * j - 1);
const unzigzag = (n: number): number => (n % 2 === 0 ? n / 2 : -(n + 1) / 2);

const CHECK_LIMIT = 16;
// 375^4 > 2^32 and 375^3 > 2^20, counting the shorter words too.
const MAX_I_SYLLABLES = 4;
const MAX_J_SYLLABLES = 3;

/**
 * The 4-bit check folded into the second word. A mixing hash of both indices, so a typo
 * in either word, or the two words swapped, is caught 15 times in 16. The salt was
 * chosen so that the example in 07, `tavu-mirel`, is a valid sector.
 */
function check(i: number, j: number): number {
  // `j` here is the zigzag value, so every name valid before j was signed is still valid.
  let h = Math.imul(i ^ 0x2c1b3c7a, 0x9e3779b1);
  h ^= Math.imul(j ^ (h >>> 15), 0x85ebca77);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae3d);
  h ^= h >>> 16;
  return (h >>> 0) % CHECK_LIMIT;
}

/**
 * Grid index to a sector name such as `tavu-mirel`. The first word is `i`; the second
 * carries `j` (signed, from the centre line) and the check value. Small indices give
 * short words.
 */
export function encodeSector(i: number, j: number): string {
  if (!Number.isInteger(i) || i < 0 || i >= SECTOR_I_LIMIT) {
    throw new RangeError(`sector i out of range: ${i}`);
  }
  if (!Number.isInteger(j) || j < SECTOR_J_MIN || j >= SECTOR_J_LIMIT) {
    throw new RangeError(`sector j out of range: ${j}`);
  }
  const n = zigzag(j);
  return `${numberToWord(i)}-${numberToWord(n * CHECK_LIMIT + check(i, n))}`;
}

// Longest valid sector name is 4*3 + 1 + 3*3 = 22 chars; cap early to avoid oversized lowercasing.
const MAX_SECTOR_NAME_LENGTH = 32;

/** Sector name to grid index, or null if it is not a valid name (bad syllables, out of range, or a failed check). */
export function decodeSector(name: string): [number, number] | null {
  if (typeof name !== 'string') return null;
  const trimmed = name.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_SECTOR_NAME_LENGTH) return null;
  const parts = trimmed.toLowerCase().split('-');
  if (parts.length !== 2) return null;
  const i = wordToNumber(parts[0] ?? '', MAX_I_SYLLABLES);
  const jc = wordToNumber(parts[1] ?? '', MAX_J_SYLLABLES);
  if (i === null || jc === null || i >= SECTOR_I_LIMIT) return null;
  const c = jc % CHECK_LIMIT;
  const n = (jc - c) / CHECK_LIMIT;
  if (n >= ZIGZAG_LIMIT || check(i, n) !== c) return null;
  return [i, unzigzag(n)];
}

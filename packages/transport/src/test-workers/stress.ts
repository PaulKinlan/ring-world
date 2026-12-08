// Deterministic payload writer shared by the snapshot stress worker and unit tests (#563).
import { beginWrite, endWrite, type SnapshotViews } from '@arcward/core';
import { STRESS_COUNT, STRESS_FIRST, STRESS_SUM } from './types.ts';

/** Knuth 32-bit multiplicative hash constant (odd, so coprime to 2^32). */
export const STRESS_HASH_MULT = 2654435761;

/**
 * Writes `STRESS_COUNT` consecutive uint32 values starting at `imul(k, STRESS_HASH_MULT) >>> 0`
 * plus their wrapping uint32 checksum inside a seqlock bracket. Uses 32-bit `Math.imul` so
 * writes remain exact past `k = floor(Number.MAX_SAFE_INTEGER / 2654435761) = 3,393,262`.
 */
export function writeStress(v: SnapshotViews, k: number): void {
  beginWrite(v);
  const base = Math.imul(k, STRESS_HASH_MULT) >>> 0;
  let sum = 0;
  for (let i = 0; i < STRESS_COUNT; i++) {
    const x = (base + i) >>> 0;
    v.u32[STRESS_FIRST + i] = x;
    sum = (sum + x) >>> 0;
  }
  v.u32[STRESS_SUM] = sum;
  endWrite(v);
}

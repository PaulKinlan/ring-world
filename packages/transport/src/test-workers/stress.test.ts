import { snapshotViews } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { STRESS_HASH_MULT, writeStress } from './stress.ts';
import { STRESS_BYTES, STRESS_COUNT, STRESS_FIRST, STRESS_SUM } from './types.ts';

/** Modular inverse of STRESS_HASH_MULT (2654435761) mod 2^32. */
const STRESS_HASH_INV = 244002641;

function assertWholeWrite(u32: Uint32Array): void {
  const x0 = u32[STRESS_FIRST] ?? 0;
  let sum = 0;
  for (let i = 0; i < STRESS_COUNT; i++) {
    const x = u32[STRESS_FIRST + i] ?? 0;
    expect(x).toBe((x0 + i) >>> 0);
    sum = (sum + x) >>> 0;
  }
  expect(u32[STRESS_SUM]).toBe(sum);
}

describe('writeStress (#563)', () => {
  it('stays exact across the float64 MAX_SAFE_INTEGER product boundary and uint32 wraparound', () => {
    expect(Math.imul(STRESS_HASH_MULT, STRESS_HASH_INV) >>> 0).toBe(1);
    const views = snapshotViews(new ArrayBuffer(STRESS_BYTES));
    const wrapK = Math.imul(0xffff_ffff - 5, STRESS_HASH_INV) >>> 0;
    const edgeKs = [
      1,
      2,
      3_393_262, // last k where k * 2654435761 <= Number.MAX_SAFE_INTEGER
      3_393_263, // first k that lost low-bit precision under float64 multiply
      10_000_000,
      20_000_000,
      wrapK,
      0x7fff_ffff,
      0x8000_0000,
      0xffff_ffff,
    ];
    for (const k of edgeKs) {
      writeStress(views, k);
      assertWholeWrite(views.u32);
    }
    expect(views.i32[0]).toBe(edgeKs.length * 2);

    // Distinct adjacent counters produce distinct base values across the old overflow threshold.
    let prevBase = -1;
    for (let k = 3_393_260; k <= 3_393_360; k++) {
      writeStress(views, k);
      assertWholeWrite(views.u32);
      const base = views.u32[STRESS_FIRST] ?? 0;
      expect(base).not.toBe(prevBase);
      prevBase = base;
    }
  });
});

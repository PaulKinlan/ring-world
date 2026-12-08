// Browser verification: synchronous WebAssembly instantiation on Chromium's main thread
// and bit-for-bit parity with the retained TypeScript fdlibm reference across all golden vectors.
import { describe, expect, it } from 'vitest';
import vectors from '../golden/vectors.json' with { type: 'json' };
import { datan as tsAtan, datan2 as tsAtan2 } from './atan.ts';
import { dexp as tsExp } from './exp.ts';
import { dhypot as tsHypot } from './hypot.ts';
import { dlog as tsLog } from './log.ts';
import { dpow as tsPow } from './pow.ts';
import { fromHex, type GoldenRow, sameBits, toHex } from './testing/table.ts';
import { dcos as tsCos, dsin as tsSin, dtan as tsTan } from './trig.ts';
import {
  datan,
  datan2,
  dcos,
  dexp,
  dhypot,
  dlog,
  dpow,
  dsin,
  dsinBatch,
  dtan,
  getElemWasmBytes,
  getPowWasmBytes,
  getRempio2WasmBytes,
  getTrigWasmBytes,
} from './wasm/runtime.ts';

const SETS = vectors as Record<string, GoldenRow[]>;

describe('detmath WebAssembly modules (chromium)', () => {
  it('compile synchronously on the browser main thread within the 4096-byte spec cap', () => {
    for (const bytes of [
      getElemWasmBytes(),
      getPowWasmBytes(),
      getRempio2WasmBytes(),
      getTrigWasmBytes(),
    ]) {
      expect(bytes.byteLength).toBeLessThanOrEqual(4096);
      expect(new WebAssembly.Module(bytes)).toBeInstanceOf(WebAssembly.Module);
    }
  });

  it('match the TypeScript fdlibm reference bit-for-bit across all golden vectors', () => {
    const pairs: [string, (...a: number[]) => number, (...a: number[]) => number][] = [
      ['dsin', dsin, tsSin],
      ['dcos', dcos, tsCos],
      ['dtan', dtan, tsTan],
      ['datan', datan, tsAtan],
      ['datan2', datan2, tsAtan2],
      ['dexp', dexp, tsExp],
      ['dlog', dlog, tsLog],
      ['dpow', dpow, tsPow],
      ['dhypot', dhypot, tsHypot],
    ];
    for (const [name, wasmFn, tsFn] of pairs) {
      const rows = SETS[name] ?? [];
      const wrong: string[] = [];
      for (const row of rows) {
        const args = row.in.map(fromHex);
        const w = wasmFn(...args);
        const t = tsFn(...args);
        if (!sameBits(w, t)) {
          wrong.push(`${name}(${row.in.join(', ')}): wasm=${toHex(w)} ts=${toHex(t)}`);
        }
      }
      expect(wrong, name).toEqual([]);
    }
  });

  it('runs bulk dsinBatch in Chromium identically to scalar dsin', () => {
    const xs = Float64Array.from({ length: 512 }, (_, i) => (i - 256) * 0.05);
    const out = dsinBatch(xs);
    for (let i = 0; i < xs.length; i++) {
      expect(sameBits(out[i] as number, dsin(xs[i] as number))).toBe(true);
    }
  });
});

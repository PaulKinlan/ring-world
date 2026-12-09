// Verifies the Cloudflare Workers (`workerd`) conditional entry point for `@arcward/detmath` (#878)
// matches the default WebAssembly entry point bit-for-bit across all scalar golden vectors,
// batch APIs, aliasing/overlap edge cases, and public export surface.
import { describe, expect, it } from 'vitest';
import vectors from '../golden/vectors.json' with { type: 'json' };
import * as defaultEntry from './index.ts';
import { fromHex, type GoldenRow, sameBits, toHex } from './testing/table.ts';
import * as workerdEntry from './workerd.ts';

const SETS = vectors as Record<string, GoldenRow[]>;

describe('@arcward/detmath workerd entry (#878)', () => {
  it('exports the exact same public symbols as src/index.ts', () => {
    expect(Object.keys(workerdEntry).sort()).toEqual(Object.keys(defaultEntry).sort());
  });

  it('matches default WebAssembly scalar outputs bit-for-bit across all golden vectors', () => {
    const pairs: [string, (...a: number[]) => number, (...a: number[]) => number][] = [
      ['dsin', defaultEntry.dsin, workerdEntry.dsin],
      ['dcos', defaultEntry.dcos, workerdEntry.dcos],
      ['dtan', defaultEntry.dtan, workerdEntry.dtan],
      ['datan', defaultEntry.datan, workerdEntry.datan],
      ['datan2', defaultEntry.datan2, workerdEntry.datan2],
      ['dexp', defaultEntry.dexp, workerdEntry.dexp],
      ['dlog', defaultEntry.dlog, workerdEntry.dlog],
      ['dpow', defaultEntry.dpow, workerdEntry.dpow],
      ['dhypot', defaultEntry.dhypot, workerdEntry.dhypot],
    ];
    for (const [name, wasmFn, wdFn] of pairs) {
      const rows = SETS[name] ?? [];
      expect(rows.length, name).toBeGreaterThanOrEqual(200);
      const wrong: string[] = [];
      for (const row of rows) {
        const args = row.in.map(fromHex);
        const w = wasmFn(...args);
        const wd = wdFn(...args);
        if (!sameBits(w, wd)) {
          wrong.push(`${name}(${row.in.join(', ')}): wasm=${toHex(w)} workerd=${toHex(wd)}`);
        }
      }
      expect(wrong, `${name} mismatches`).toEqual([]);
    }
  });

  it('matches default WebAssembly batch outputs bit-for-bit including aliasing and overlaps', () => {
    const xs = new Float64Array([
      -1e6,
      -3.5,
      -0,
      0,
      0.25,
      1,
      2.5,
      100,
      Number.NaN,
      Number.POSITIVE_INFINITY,
    ]);
    const ys = new Float64Array([2, -0.5, 0, -0, 1.5, -1, 0.5, -3, 1, -2]);

    const unary: [
      string,
      (x: Float64Array, out?: Float64Array) => Float64Array,
      (x: Float64Array, out?: Float64Array) => Float64Array,
    ][] = [
      ['dsinBatch', defaultEntry.dsinBatch, workerdEntry.dsinBatch],
      ['dcosBatch', defaultEntry.dcosBatch, workerdEntry.dcosBatch],
      ['dtanBatch', defaultEntry.dtanBatch, workerdEntry.dtanBatch],
      ['dexpBatch', defaultEntry.dexpBatch, workerdEntry.dexpBatch],
      ['dlogBatch', defaultEntry.dlogBatch, workerdEntry.dlogBatch],
    ];
    for (const [name, wFn, wdFn] of unary) {
      const wOut = wFn(xs);
      const wdOut = wdFn(xs);
      expect(wdOut.length, name).toBe(wOut.length);
      for (let i = 0; i < wOut.length; i++) {
        expect(sameBits(wOut[i] as number, wdOut[i] as number), `${name}[${i}]`).toBe(true);
      }

      // Forward-overlapping subarray views on the same ArrayBuffer.
      const shared = new Float64Array(xs.length + 3);
      shared.set(xs, 0);
      const src = shared.subarray(0, xs.length);
      const dst = shared.subarray(2, xs.length + 2);
      const returned = wdFn(src, dst);
      expect(returned).toBe(dst);
      for (let i = 0; i < wOut.length; i++) {
        expect(sameBits(wOut[i] as number, dst[i] as number), `${name} overlap[${i}]`).toBe(true);
      }

      // Empty array returns empty output cleanly.
      expect(wdFn(new Float64Array(0)).length).toBe(0);
    }

    const binary: [
      string,
      (a: Float64Array, b: Float64Array, out?: Float64Array) => Float64Array,
      (a: Float64Array, b: Float64Array, out?: Float64Array) => Float64Array,
    ][] = [
      ['dpowBatch', defaultEntry.dpowBatch, workerdEntry.dpowBatch],
      ['datan2Batch', defaultEntry.datan2Batch, workerdEntry.datan2Batch],
    ];
    for (const [name, wFn, wdFn] of binary) {
      const wOut = wFn(xs, ys);
      const wdOut = wdFn(xs, ys);
      for (let i = 0; i < wOut.length; i++) {
        expect(sameBits(wOut[i] as number, wdOut[i] as number), `${name}[${i}]`).toBe(true);
      }
      // Forward overlap on binary inputs.
      const shared = new Float64Array(xs.length + 3);
      shared.set(xs, 0);
      const srcA = shared.subarray(0, xs.length);
      const dst = shared.subarray(1, xs.length + 1);
      wdFn(srcA, ys, dst);
      for (let i = 0; i < wOut.length; i++) {
        expect(sameBits(wOut[i] as number, dst[i] as number), `${name} overlap[${i}]`).toBe(true);
      }
    }
  });

  it('enforces RangeError buffer validation and documents Wasm module helpers in workerd', () => {
    expect(() => workerdEntry.dsinBatch(null as unknown as Float64Array)).toThrow(RangeError);
    expect(() => workerdEntry.dsinBatch(new Float64Array(4), new Float64Array(2))).toThrow(
      RangeError,
    );
    expect(() => workerdEntry.dpowBatch(new Float64Array(3), new Float64Array(2))).toThrow(
      RangeError,
    );
    expect(() => workerdEntry.getDetmathWasmModules()).toThrow(/workerd/i);
    expect(() =>
      workerdEntry.seedDetmathWasmModules({} as workerdEntry.DetmathWasmModules),
    ).not.toThrow();
  });
});

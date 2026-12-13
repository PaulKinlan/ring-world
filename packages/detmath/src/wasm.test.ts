// Verifies WebAssembly modules (size <= 4096 bytes for sync main-thread compilation,
// validity, exact match against committed .wasm binaries, bit-for-bit equality against
// the retained TypeScript fdlibm reference across all golden vectors, and bulk batch APIs).
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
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
  datan2Batch,
  dcos,
  dcosBatch,
  dexp,
  dexpBatch,
  dhypot,
  dlog,
  dlogBatch,
  dpow,
  dpowBatch,
  dsin,
  dsinBatch,
  dtan,
  dtanBatch,
  getElemWasmBytes,
  getPowWasmBytes,
  getRempio2WasmBytes,
  getTrigWasmBytes,
  seedDetmathWasmModules,
} from './wasm/runtime.ts';

const SETS = vectors as Record<string, GoldenRow[]>;
const wasmDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'wasm');

describe('detmath WebAssembly modules (node)', () => {
  it('keep every module valid, <= 4096 bytes, and byte-identical to committed .wasm files', () => {
    const entries: [string, Uint8Array<ArrayBuffer>][] = [
      ['detmath-elem.wasm', getElemWasmBytes()],
      ['detmath-pow.wasm', getPowWasmBytes()],
      ['detmath-rempio2.wasm', getRempio2WasmBytes()],
      ['detmath-trig.wasm', getTrigWasmBytes()],
    ];
    for (const [file, bytes] of entries) {
      expect(WebAssembly.validate(bytes), file).toBe(true);
      expect(bytes.byteLength, file).toBeLessThanOrEqual(4096);
      const onDisk = new Uint8Array(readFileSync(join(wasmDir, file)));
      expect(bytes, `${file} matches src/wasm/bytes.ts`).toEqual(onDisk);
    }

    // All three memory-owning modules enforce an explicit 2-page upper bound (`grow(1)` throws).
    for (const bytes of [getElemWasmBytes(), getPowWasmBytes(), getRempio2WasmBytes()]) {
      const inst = new WebAssembly.Instance(new WebAssembly.Module(bytes));
      const mem = inst.exports.mem as WebAssembly.Memory;
      expect(mem.buffer.byteLength).toBe(2 * 65_536);
      expect(() => mem.grow(1)).toThrow(RangeError);
    }
    const remInst = new WebAssembly.Instance(new WebAssembly.Module(getRempio2WasmBytes()));
    const trigInst = new WebAssembly.Instance(new WebAssembly.Module(getTrigWasmBytes()), {
      rem: {
        mem: remInst.exports.mem as WebAssembly.Memory,
        rempio2: remInst.exports.rempio2 as WebAssembly.ExportValue,
      },
    });
    expect(typeof trigInst.exports.dsin).toBe('function');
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
      expect(rows.length, name).toBeGreaterThanOrEqual(200);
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

  it('produce identical bits from bulk batch entry points including chunk boundaries (> 4096)', () => {
    const n = 5000;
    const xs = new Float64Array(n);
    const pos = new Float64Array(n);
    const ys = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      xs[i] = (i - 2500) * 0.013;
      pos[i] = (i + 1) * 0.17;
      ys[i] = ((i % 97) - 48) * 0.11;
    }

    const unaryCases: [
      string,
      (a: Float64Array, o?: Float64Array) => Float64Array,
      (x: number) => number,
      Float64Array,
    ][] = [
      ['dsinBatch', dsinBatch, dsin, xs],
      ['dcosBatch', dcosBatch, dcos, xs],
      ['dtanBatch', dtanBatch, dtan, xs],
      ['dexpBatch', dexpBatch, dexp, ys],
      ['dlogBatch', dlogBatch, dlog, pos],
    ];
    for (const [name, batchFn, scalarFn, input] of unaryCases) {
      const out = batchFn(input);
      expect(out.length).toBe(n);
      for (let i = 0; i < n; i++) {
        expect(sameBits(out[i] as number, scalarFn(input[i] as number)), `${name}[${i}]`).toBe(
          true,
        );
      }
      // In-place support (out === input)
      const copy = new Float64Array(input);
      expect(batchFn(copy, copy)).toBe(copy);
      for (let i = 0; i < 32; i++) {
        expect(sameBits(copy[i] as number, out[i] as number), `${name} in-place [${i}]`).toBe(true);
      }
    }

    const powOut = dpowBatch(pos, ys);
    const atan2Out = datan2Batch(ys, xs);
    for (let i = 0; i < n; i++) {
      expect(sameBits(powOut[i] as number, dpow(pos[i] as number, ys[i] as number))).toBe(true);
      expect(sameBits(atan2Out[i] as number, datan2(ys[i] as number, xs[i] as number))).toBe(true);
    }

    expect(() => dsinBatch(xs, new Float64Array(10))).toThrow(RangeError);
    expect(() => dpowBatch(pos, new Float64Array(10))).toThrow(RangeError);
    expect(() => datan2Batch(ys, xs, new Float64Array(10))).toThrow(RangeError);
    expect(() => datan2Batch(ys, new Float64Array(10))).toThrow(RangeError);
    expect(dsinBatch(new Float64Array(0)).length).toBe(0);
    expect(dpowBatch(new Float64Array(0), new Float64Array(0)).length).toBe(0);
    expect(datan2Batch(new Float64Array(0), new Float64Array(0)).length).toBe(0);
  });

  it('preserves unread inputs for forward-overlapping views across chunk boundaries (> 4096)', () => {
    const unaryBuf = new Float64Array(5001).fill(2);
    const unaryOut = unaryBuf.subarray(1);
    dlogBatch(unaryBuf.subarray(0, 5000), unaryOut);
    const wantLog2 = dlog(2);
    expect(sameBits(unaryOut[0] as number, wantLog2)).toBe(true);
    expect(sameBits(unaryOut[4095] as number, wantLog2)).toBe(true);
    expect(sameBits(unaryOut[4096] as number, wantLog2)).toBe(true);
    expect(sameBits(unaryOut[4999] as number, wantLog2)).toBe(true);

    // Binary forward overlap on first operand (bases).
    const baseBuf = new Float64Array(5001).fill(2);
    const expConst = new Float64Array(5000).fill(3);
    const powOutA = baseBuf.subarray(1);
    dpowBatch(baseBuf.subarray(0, 5000), expConst, powOutA);
    expect(sameBits(powOutA[0] as number, 8)).toBe(true);
    expect(sameBits(powOutA[4096] as number, 8)).toBe(true);
    expect(sameBits(powOutA[4999] as number, 8)).toBe(true);

    // Binary forward overlap on second operand (exponents).
    const baseConst = new Float64Array(5000).fill(2);
    const expBuf = new Float64Array(5001).fill(3);
    const powOutB = expBuf.subarray(1);
    dpowBatch(baseConst, expBuf.subarray(0, 5000), powOutB);
    expect(sameBits(powOutB[0] as number, 8)).toBe(true);
    expect(sameBits(powOutB[4096] as number, 8)).toBe(true);
    expect(sameBits(powOutB[4999] as number, 8)).toBe(true);
  });

  it('rejects null, plain arrays, and non-Float64Array buffers on batch calls cleanly', () => {
    expect(() => seedDetmathWasmModules([] as never)).not.toThrow();
    expect(() => dsinBatch(null as unknown as Float64Array)).toThrow(RangeError);
    expect(() => dsinBatch([0, 1] as unknown as Float64Array)).toThrow(RangeError);
    expect(() => dsinBatch(new Float32Array(2) as unknown as Float64Array)).toThrow(RangeError);
    expect(() =>
      dcosBatch(new Float64Array(0), new Float32Array(2) as unknown as Float64Array),
    ).toThrow(RangeError);
    expect(() => dpowBatch(new Float64Array(2), null as unknown as Float64Array)).toThrow(
      RangeError,
    );
    expect(() =>
      datan2Batch(new Float64Array(0), new Float64Array(0), [] as unknown as Float64Array),
    ).toThrow(RangeError);
  });
});

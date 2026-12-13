import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../../context/ring-context.ts';
import { type ProvinceCarve, provinceCarve, SEG_DRY } from '../../water/carve/prepare.ts';
import {
  collectBlockWaterfalls,
  collectBlockWaterfallsTs,
  type WaterfallCandidate,
} from '../probe.ts';
import { resolveWat2Wasm, validateWasmBytes } from './build.ts';
import {
  disposeProbeWaterfallWasmInstance,
  getProbeWaterfallKernelWasmBytes,
  getProbeWaterfallWasmRuntime,
  isProbeWaterfallWasmAvailable,
  PROBE_WATERFALL_CHUNK_SEGS,
  PROBE_WATERFALL_WASM_MIN_SEGS,
  setForceProbeWaterfallTsFallback,
} from './index.ts';

function makeSyntheticCarve(count: number, allocLen = count, wfEvery = 37): ProvinceCarve {
  const flags = new Uint8Array(allocLen);
  const sa = new Float64Array(allocLen);
  const sb = new Float64Array(allocLen);
  const ax = new Float64Array(allocLen);
  const ay = new Float64Array(allocLen);
  const bx = new Float64Array(allocLen);
  const by = new Float64Array(allocLen);
  const ha = new Float64Array(allocLen);
  const hb = new Float64Array(allocLen);
  const da = new Float64Array(allocLen);
  const db = new Float64Array(allocLen);
  const va = new Float64Array(allocLen);
  const vb = new Float64Array(allocLen);

  for (let i = 0; i < count; i++) {
    flags[i] = i % 5 === 1 ? SEG_DRY : 1;
    sa[i] = 120 + (i % 13);
    sb[i] = (sa[i] as number) - (i % wfEvery === 0 ? 28 : 1.25);
    ax[i] = (i % 32) * 180;
    ay[i] = Math.floor((i % 256) / 32) * 180;
    bx[i] = (ax[i] as number) + 80;
    by[i] = (ay[i] as number) + 40;
    ha[i] = hb[i] = 7.5;
    da[i] = db[i] = 2.2;
    va[i] = vb[i] = 1.9;
  }

  return {
    provinceId: 0,
    originS: 2048,
    originU: -1200,
    cellM: 256,
    nx: 16,
    ny: 16,
    spanS: 4096,
    count,
    ax,
    ay,
    bx,
    by,
    sa,
    sb,
    ha,
    hb,
    da,
    db,
    va,
    vb,
    valley: new Float64Array(allocLen),
    m1: new Float64Array(allocLen),
    m2: new Float64Array(allocLen),
    reach: new Float64Array(allocLen),
    flags,
    bucketStart: new Int32Array(257),
    bucketItems: new Int32Array(0),
    lakeIndex: new Uint16Array(256),
    lakeLevel: new Float64Array(0),
    lakeDepth: new Float64Array(0),
    lakeDry: new Uint8Array(0),
    lakeNear: new Uint8Array(256),
    gullyDir: new Uint8Array(256),
  };
}

describe('worldgen probe waterfall WAT/WASM kernel', () => {
  it('compiles synchronously under 4,096 B with 0 imports and static fixed 2-page memory', () => {
    const bytes = getProbeWaterfallKernelWasmBytes();
    const diskBytes = new Uint8Array(
      readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'probe-waterfall-kernel.wasm')),
    );
    expect(bytes).toEqual(diskBytes);
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(4096);
    validateWasmBytes(bytes, 'probe-waterfall-kernel.wasm');

    const mod = new WebAssembly.Module(bytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const wat2wasm = resolveWat2Wasm();
    expect(wat2wasm === null || typeof wat2wasm === 'string').toBe(true);

    expect(isProbeWaterfallWasmAvailable()).toBe(true);
    const rt = getProbeWaterfallWasmRuntime();
    expect(rt).not.toBeNull();
    expect(rt?.mem.buffer.byteLength).toBe(131072);
    expect(() => rt?.mem.grow(1)).toThrow(RangeError);
    expect(rt?.filterWaterfallCandidates(-5, SEG_DRY, 8)).toBe(0);
    expect(rt?.filterWaterfallCandidates(0, SEG_DRY, 8)).toBe(0);
  });

  it('matches pure-TS collectBlockWaterfallsTs bit-for-bit across all 5 ring presets & chunk seams', () => {
    const presetNames = ['small', 'tuned', 'orbital', 'bishop', 'great'] as const;
    try {
      for (const presetName of presetNames) {
        const { spec } = ringSpecFromName(`wf-parity-${presetName}`, presets[presetName]);
        const ctx = ringContext(spec);
        const C = spec.circumferenceM;
        const pc = provinceCarve(ctx, 1);

        const wasmOut: WaterfallCandidate[] = [];
        const tsOut: WaterfallCandidate[] = [];
        collectBlockWaterfalls(pc, C, 0, C, -ctx.halfWidthM, ctx.halfWidthM, wasmOut);
        collectBlockWaterfallsTs(pc, C, 0, C, -ctx.halfWidthM, ctx.halfWidthM, tsOut);
        expect(wasmOut).toEqual(tsOut);

        setForceProbeWaterfallTsFallback(true);
        const fallbackOut: WaterfallCandidate[] = [];
        collectBlockWaterfalls(pc, C, 0, C, -ctx.halfWidthM, ctx.halfWidthM, fallbackOut);
        expect(fallbackOut).toEqual(tsOut);
        setForceProbeWaterfallTsFallback(false);
      }

      // Exercise crossover (< 64), exact chunk seam (4095, 4096, 4097), multi-chunk (8500),
      // and oversized TypedArray backing (`allocLen > count`).
      for (const [count, allocLen] of [
        [1, 1],
        [PROBE_WATERFALL_WASM_MIN_SEGS - 1, PROBE_WATERFALL_WASM_MIN_SEGS - 1],
        [PROBE_WATERFALL_WASM_MIN_SEGS, PROBE_WATERFALL_WASM_MIN_SEGS],
        [PROBE_WATERFALL_CHUNK_SEGS - 1, PROBE_WATERFALL_CHUNK_SEGS + 32],
        [PROBE_WATERFALL_CHUNK_SEGS, PROBE_WATERFALL_CHUNK_SEGS],
        [PROBE_WATERFALL_CHUNK_SEGS + 1, PROBE_WATERFALL_CHUNK_SEGS + 1],
        [8500, 8600],
      ] as const) {
        const pc = makeSyntheticCarve(count, allocLen);
        const wasmOut: WaterfallCandidate[] = [];
        const tsOut: WaterfallCandidate[] = [];
        collectBlockWaterfalls(pc, 1_000_000, 0, 100_000, -10_000, 10_000, wasmOut);
        collectBlockWaterfallsTs(pc, 1_000_000, 0, 100_000, -10_000, 10_000, tsOut);
        expect(wasmOut).toEqual(tsOut);
        expect(wasmOut.length).toBeGreaterThan(0);
      }

      // Inject NaN / +Inf / -Inf / overflow +Inf / zero-length segments across chunk boundaries.
      const edgePc = makeSyntheticCarve(4200, 4200, 19);
      edgePc.sa[70] = Number.NaN;
      edgePc.sb[71] = Number.NaN;
      edgePc.sa[72] = Number.POSITIVE_INFINITY;
      edgePc.sb[72] = 0;
      edgePc.sa[73] = 1e308;
      edgePc.sb[73] = -1e308;
      edgePc.sa[74] = 100;
      edgePc.sb[74] = Number.POSITIVE_INFINITY;
      edgePc.sa[75] = -0;
      edgePc.sb[75] = -10;
      edgePc.bx[75] = edgePc.ax[75] as number;
      edgePc.by[75] = edgePc.ay[75] as number;
      edgePc.sa[4095] = Number.POSITIVE_INFINITY;
      edgePc.sb[4095] = 0;
      edgePc.sa[4096] = 100;
      edgePc.sb[4096] = 80;
      edgePc.flags[4096] = 1;
      const edgeWasm: WaterfallCandidate[] = [];
      const edgeTs: WaterfallCandidate[] = [];
      collectBlockWaterfalls(edgePc, 1_000_000, 0, 100_000, -10_000, 10_000, edgeWasm);
      collectBlockWaterfallsTs(edgePc, 1_000_000, 0, 100_000, -10_000, 10_000, edgeTs);
      expect(edgeWasm).toEqual(edgeTs);
    } finally {
      setForceProbeWaterfallTsFallback(false);
    }
  });

  it('meets Rule-9 waterfall collection budget for 4,096 segments under 10x CI margin', async () => {
    const pc = makeSyntheticCarve(4096, 4096, 127);
    const out: WaterfallCandidate[] = [];

    const tsM = await measureBudget(
      () => {
        out.length = 0;
        collectBlockWaterfallsTs(pc, 1_000_000, 0, 100_000, -10_000, 10_000, out);
        return out.length;
      },
      { rounds: 8, warmups: 3 },
    );

    const wasmM = await measureBudget(
      () => {
        out.length = 0;
        collectBlockWaterfalls(pc, 1_000_000, 0, 100_000, -10_000, 10_000, out);
        return out.length;
      },
      { rounds: 8, warmups: 3 },
    );

    const speedup = tsM.ms / Math.max(1e-6, wasmM.ms);
    console.log(
      `[probe-waterfall wasm] n=4096: ts=${tsM.ms.toFixed(4)}ms -> wasm=${wasmM.ms.toFixed(4)}ms (norm=${wasmM.normalisedMs.toFixed(4)}ms, ${speedup.toFixed(2)}x)`,
    );

    // Real budget: <= 0.1 ms for 4,096 segments; fail only at 10x (Rule 9).
    expect(wasmM.normalisedMs).toBeLessThan(1.0);
  });

  it('disposes linear WASM memory cleanly and restores bit-exact output after re-instantiation', () => {
    const pc = makeSyntheticCarve(512, 512, 19);
    const out1: WaterfallCandidate[] = [];
    collectBlockWaterfalls(pc, 1_000_000, 0, 100_000, -10_000, 10_000, out1);
    const rt1 = getProbeWaterfallWasmRuntime();
    expect(rt1).not.toBeNull();

    disposeProbeWaterfallWasmInstance();
    expect(isProbeWaterfallWasmAvailable()).toBe(true);

    const out2: WaterfallCandidate[] = [];
    collectBlockWaterfalls(pc, 1_000_000, 0, 100_000, -10_000, 10_000, out2);
    const rt2 = getProbeWaterfallWasmRuntime();
    expect(rt2).not.toBeNull();
    expect(rt2).not.toBe(rt1);
    expect(out2).toEqual(out1);
  });
});

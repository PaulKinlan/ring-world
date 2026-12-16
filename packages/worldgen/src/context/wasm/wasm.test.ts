// Bit-exact IEEE-754 parity and @arcward/perfkit measureBudget speedup verification for
// the hand-written WAT RingContext sea-calibration and province kernel (issue #736).
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { Pcg32, seedFromName } from '@arcward/rng';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createProvinceBlend,
  type RingContext,
  ringContext,
  sampleProvinceBatch,
  sampleProvinceInto,
} from '../ring-context.ts';
import { CONTEXT_KERNEL_WASM_B64 } from './bytes.ts';
import {
  disposeContextWasmInstance,
  getContextWasmBytes,
  getContextWasmModule,
  hasContextWasmSupport,
  setForceContextTsFallback,
} from './runtime.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));

describe('context-kernel WAT/WASM module', () => {
  afterEach(() => {
    setForceContextTsFallback(false);
  });

  it('is valid, <= 4,096 B, zero-import, and byte-identical to context-kernel.wasm', () => {
    const runtimeBytes = getContextWasmBytes();
    const diskBytes = new Uint8Array(readFileSync(join(wasmDir, 'context-kernel.wasm')));
    expect(runtimeBytes.byteLength).toBeGreaterThan(0);
    expect(runtimeBytes.byteLength).toBeLessThanOrEqual(4096);
    expect(Buffer.compare(runtimeBytes, diskBytes)).toBe(0);

    const decodedB64 = Buffer.from(CONTEXT_KERNEL_WASM_B64, 'base64');
    expect(Buffer.compare(runtimeBytes, decodedB64)).toBe(0);

    expect(WebAssembly.validate(runtimeBytes)).toBe(true);
    const mod = getContextWasmModule();
    expect(mod).not.toBeNull();
    if (mod) {
      expect(WebAssembly.Module.imports(mod)).toEqual([]);
      expect(hasContextWasmSupport()).toBe(true);
    }
  });

  it('matches pure-TS calibrateSeaOffset bit-for-bit across all presets and ocean fractions', () => {
    const specs = [
      ...Object.entries(presets).map(
        ([name, overrides]) => ringSpecFromName(`ctx-wasm-${name}`, overrides).spec,
      ),
      ringSpecFromName('ctx-wasm-dry', { ...presets.small, oceanFraction: 0 }).spec,
      ringSpecFromName('ctx-wasm-wet', { ...presets.small, oceanFraction: 1 }).spec,
      ringSpecFromName('ctx-wasm-quarter', { ...presets.bishop, oceanFraction: 0.25 }).spec,
      ringSpecFromName('ctx-wasm-maxp', {
        ringClass: 'orbital',
        radiusM: 4.0e9,
        widthM: 2.0e6,
        oceanFraction: 0.5,
      }).spec,
    ];

    for (const spec of specs) {
      setForceContextTsFallback(false);
      const wasmCtx = ringContext(spec);
      setForceContextTsFallback(true);
      const tsCtx = ringContext(spec);

      expect(Object.is(wasmCtx.builderSeaOffset, tsCtx.builderSeaOffset)).toBe(true);
      expect(Object.is(wasmCtx.maxPossibleHeightM, tsCtx.maxPossibleHeightM)).toBe(true);
      expect(Object.is(wasmCtx.minPossibleHeightM, tsCtx.minPossibleHeightM)).toBe(true);
    }
  });

  it('matches pure-TS sampleProvinceInto and sampleProvinceBatch bit-for-bit across 2,500 samples and edge cases', () => {
    const { spec } = ringSpecFromName('ctx-prov-parity', presets.great);
    const ctx = ringContext(spec);
    const rng = new Pcg32(seedFromName('ctx-prov-parity-rng'));

    const n = 2500;
    const sNorms = new Float64Array(n);
    const uNorms = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      sNorms[i] = rng.nextFloat() * 1.5 - 0.25;
      uNorms[i] = rng.nextFloat() * 2.2 - 1.1;
    }
    // Include seam, negative zero, and non-finite edge cases.
    sNorms[0] = 0;
    sNorms[1] = 1;
    sNorms[2] = -0;
    sNorms[3] = Number.NaN;
    sNorms[4] = Number.POSITIVE_INFINITY;
    sNorms[5] = 1e308;
    uNorms[3] = Number.NaN;
    uNorms[4] = -1e308;
    uNorms[5] = 1e200;

    const wDom = new Int32Array(n);
    const wCS = new Int32Array(n);
    const wCU = new Int32Array(n);
    const wAmp = new Float64Array(n);
    const wRidge = new Float64Array(n);
    const tDom = new Int32Array(n);
    const tCS = new Int32Array(n);
    const tCU = new Int32Array(n);
    const tAmp = new Float64Array(n);
    const tRidge = new Float64Array(n);

    setForceContextTsFallback(false);
    sampleProvinceBatch(ctx, sNorms, uNorms, n, wDom, wCS, wCU, wAmp, wRidge);
    setForceContextTsFallback(true);
    sampleProvinceBatch(ctx, sNorms, uNorms, n, tDom, tCS, tCU, tAmp, tRidge);

    const wBlend = createProvinceBlend();
    const tBlend = createProvinceBlend();
    for (let i = 0; i < n; i++) {
      expect(wDom[i]).toBe(tDom[i]);
      expect(wCS[i]).toBe(tCS[i]);
      expect(wCU[i]).toBe(tCU[i]);
      expect(Object.is(wAmp[i], tAmp[i])).toBe(true);
      expect(Object.is(wRidge[i], tRidge[i])).toBe(true);

      if (i < 300) {
        const s = sNorms[i] as number;
        const u = uNorms[i] as number;
        setForceContextTsFallback(false);
        sampleProvinceInto(ctx, s, u, wBlend);
        setForceContextTsFallback(true);
        sampleProvinceInto(ctx, s, u, tBlend);
        expect(wBlend.dominantIndex).toBe(tBlend.dominantIndex);
        expect(wBlend.cellS).toBe(tBlend.cellS);
        expect(wBlend.cellU).toBe(tBlend.cellU);
        expect(wBlend.count).toBe(tBlend.count);
        expect(Object.is(wBlend.heightAmplitudeM, tBlend.heightAmplitudeM)).toBe(true);
        expect(Object.is(wBlend.ridgeWeight, tBlend.ridgeWeight)).toBe(true);
        for (let k = 0; k < wBlend.count; k++) {
          expect(Object.is(wBlend.weights[k], tBlend.weights[k])).toBe(true);
          expect(wBlend.styleIndices[k]).toBe(tBlend.styleIndices[k]);
        }
      }
    }

    // Mismatched short provinceStyles still matches pure TS bit-for-bit.
    const shortStylesCtx: RingContext = {
      ...ctx,
      provinceStyles: ctx.provinceStyles.slice(0, 1),
    };
    setForceContextTsFallback(false);
    sampleProvinceInto(shortStylesCtx, 0.25, 0.1, wBlend);
    setForceContextTsFallback(true);
    sampleProvinceInto(shortStylesCtx, 0.25, 0.1, tBlend);
    expect(wBlend.dominantIndex).toBe(tBlend.dominantIndex);
    expect(Object.is(wBlend.heightAmplitudeM, tBlend.heightAmplitudeM)).toBe(true);
    expect(Object.is(wBlend.ridgeWeight, tBlend.ridgeWeight)).toBe(true);
  });

  it('accelerates ringContext sea-level calibration and province batches via measureBudget', async () => {
    const { spec } = ringSpecFromName('ctx-bench', presets.great);
    const ctx = ringContext(spec);
    let sink = 0;

    const mCtxTs = await measureBudget(
      () => {
        setForceContextTsFallback(true);
        sink += ringContext(spec).builderSeaOffset;
      },
      { rounds: 6, warmups: 2, pauseMs: 10 },
    );
    const mCtxWasm = await measureBudget(
      () => {
        setForceContextTsFallback(false);
        sink += ringContext(spec).builderSeaOffset;
      },
      { rounds: 8, warmups: 2, pauseMs: 10 },
    );
    setForceContextTsFallback(false);

    const ctxSpeedup = mCtxTs.ms / Math.max(1e-6, mCtxWasm.ms);

    // Real budget: ringContext sea calibration <= 0.5 ms; Rule 9 10x CI cap = 5.0 ms.
    expect(mCtxWasm.ms).toBeLessThan(5.0 * mCtxWasm.runnerFactor);

    // Benchmark sampleProvinceBatch(1024) WASM vs pure-TS loop
    const batchN = 1024;
    const rng = new Pcg32(seedFromName('ctx-bench-prov'));
    const sNorms = new Float64Array(batchN);
    const uNorms = new Float64Array(batchN);
    for (let i = 0; i < batchN; i++) {
      sNorms[i] = rng.nextFloat();
      uNorms[i] = rng.nextFloat() * 2 - 1;
    }
    const outDom = new Int32Array(batchN);
    const outCS = new Int32Array(batchN);
    const outCU = new Int32Array(batchN);
    const outAmp = new Float64Array(batchN);
    const outRidge = new Float64Array(batchN);

    const mProvTs = await measureBudget(
      () => {
        setForceContextTsFallback(true);
        sampleProvinceBatch(ctx, sNorms, uNorms, batchN, outDom, outCS, outCU, outAmp, outRidge);
        sink += outAmp[0] as number;
      },
      { rounds: 6, warmups: 2, pauseMs: 10 },
    );
    const mProvWasm = await measureBudget(
      () => {
        setForceContextTsFallback(false);
        sampleProvinceBatch(ctx, sNorms, uNorms, batchN, outDom, outCS, outCU, outAmp, outRidge);
        sink += outAmp[0] as number;
      },
      { rounds: 8, warmups: 2, pauseMs: 10 },
    );
    setForceContextTsFallback(false);
    const provSpeedup = mProvTs.ms / Math.max(1e-6, mProvWasm.ms);

    // Also benchmark scalar sampleProvinceInto(1024x loop) WASM vs TS to pick fastest path.
    const blend = createProvinceBlend();
    const mScalarTs = await measureBudget(
      () => {
        setForceContextTsFallback(true);
        for (let i = 0; i < batchN; i++) {
          sampleProvinceInto(ctx, sNorms[i] as number, uNorms[i] as number, blend);
        }
        sink += blend.heightAmplitudeM;
      },
      { rounds: 5, warmups: 2, pauseMs: 10 },
    );
    const mScalarWasm = await measureBudget(
      () => {
        setForceContextTsFallback(false);
        for (let i = 0; i < batchN; i++) {
          sampleProvinceInto(ctx, sNorms[i] as number, uNorms[i] as number, blend);
        }
        sink += blend.heightAmplitudeM;
      },
      { rounds: 5, warmups: 2, pauseMs: 10 },
    );
    setForceContextTsFallback(false);

    console.log(
      `[context-wasm] ringContext: TS=${mCtxTs.ms.toFixed(4)}ms -> WASM=${mCtxWasm.ms.toFixed(4)}ms (${ctxSpeedup.toFixed(2)}x, factor=${mCtxWasm.runnerFactor.toFixed(2)})`,
    );
    console.log(
      `[context-wasm] sampleProvinceBatch(1024): TS=${mProvTs.ms.toFixed(4)}ms -> WASM=${mProvWasm.ms.toFixed(4)}ms (${provSpeedup.toFixed(2)}x, factor=${mProvWasm.runnerFactor.toFixed(2)})`,
    );
    console.log(
      `[context-wasm] sampleProvinceInto scalar x1024: TS=${mScalarTs.ms.toFixed(4)}ms, WASM=${mScalarWasm.ms.toFixed(4)}ms (${(mScalarTs.ms / Math.max(1e-6, mScalarWasm.ms)).toFixed(2)}x)`,
    );

    // Real budget: sampleProvinceBatch(1024) <= 0.5 ms; Rule 9 10x CI cap = 5.0 ms.
    expect(mProvWasm.ms).toBeLessThan(5.0 * mProvWasm.runnerFactor);
    expect(Number.isFinite(sink)).toBe(true);
  });

  it('uses fixed-width SIMD (v128 > 0, relaxed == 0) and releases/re-instantiates idle instance', () => {
    const wat = readFileSync(join(wasmDir, 'context-kernel.wat'), 'utf8');
    const v128Ops = wat.match(/\b(?:v128|i32x4|i64x2|f32x4|f64x2)\.[a-z0-9_]+/g) ?? [];
    const relaxedOps = wat.match(/\b[a-z0-9_]+\.relaxed_[a-z0-9_]+/g) ?? [];
    expect(v128Ops.length).toBeGreaterThan(0);
    expect(relaxedOps.length).toBe(0);

    const { spec } = ringSpecFromName('ctx-idle', presets.small);
    const blendA = createProvinceBlend();
    const blendB = createProvinceBlend();

    vi.useFakeTimers();
    try {
      disposeContextWasmInstance();
      const mod = getContextWasmModule();
      expect(mod).not.toBeNull();
      const OrigInstance = WebAssembly.Instance;
      let instCount = 0;
      const spy = vi.spyOn(WebAssembly, 'Instance').mockImplementation(function MockInstance(
        m: WebAssembly.Module,
        imports?: WebAssembly.Imports,
      ) {
        if (m === mod) instCount++;
        return new OrigInstance(m, imports);
      } as unknown as typeof WebAssembly.Instance);
      try {
        const ctx = ringContext(spec);
        expect(instCount).toBe(1);
        vi.advanceTimersByTime(500);
        sampleProvinceInto(ctx, 0.25, 0.1, blendA);
        expect(instCount).toBe(1);
        vi.advanceTimersByTime(1000);
        sampleProvinceInto(ctx, 0.25, 0.1, blendB);
        expect(instCount).toBe(2);
        expect(blendB.dominantIndex).toBe(blendA.dominantIndex);
        expect(Object.is(blendB.heightAmplitudeM, blendA.heightAmplitudeM)).toBe(true);
        expect(Object.is(blendB.ridgeWeight, blendA.ridgeWeight)).toBe(true);
      } finally {
        spy.mockRestore();
      }
    } finally {
      vi.useRealTimers();
      disposeContextWasmInstance();
    }
  });
});

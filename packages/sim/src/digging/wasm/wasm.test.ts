// Differential parity, static-memory/B64_LUT/fallback invariants, and Rule-9 measureBudget
// verification for packages/sim/src/digging/wasm/digging-kernel.wat (#736).
import { normalisePos, type RingPos, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { createVolumeStore, heightAt, ringContext } from '@arcward/worldgen';
import { describe, expect, it, vi } from 'vitest';
import { createWorld, setRing } from '../../core/world.ts';
import { viewDirection } from '../../survey/arch.ts';
import { digRaycastView, digRaycastViewTs, MAX_DIG_REACH_M } from '../raycast.ts';
import { DIGGING_FLAG, getActiveDigVolume } from '../state.ts';
import { applyDigOp } from '../system.ts';
import {
  bandRaySpanWasm,
  getDiggingKernelWasmBytes,
  getDiggingKernelWasmModule,
  isDiggingWasmAvailable,
  normalisePosBatch,
  normalisePosBatchTs,
  normalisePosWasm,
  prepareDigRayBatch,
  prepareDigRayBatchTs,
  resetDiggingWasmRuntimeForTest,
  setDiggingWasmForceFallbackForTest,
  viewDirectionWasm,
} from './runtime.ts';

function assertPosClose(a: RingPos, b: RingPos, label: string, tol = 1e-12): void {
  expect(a.ts0, `${label}:ts0`).toBe(b.ts0);
  expect(Math.abs(a.s - b.s), `${label}:s`).toBeLessThanOrEqual(tol);
  expect(Math.abs(a.u - b.u), `${label}:u`).toBeLessThanOrEqual(tol);
  expect(Math.abs(a.h - b.h), `${label}:h`).toBeLessThanOrEqual(tol);
}

describe('sim digging WAT/WASM raycast kernel', () => {
  it('ships <= 4,096 B zero-import static-memory WASM with atob-free B64_LUT decode and WebAssembly === undefined TS fallback', () => {
    resetDiggingWasmRuntimeForTest();
    try {
      vi.stubGlobal('atob', undefined);
      const bytes = getDiggingKernelWasmBytes();
      expect(bytes.byteLength).toBeGreaterThan(0);
      expect(bytes.byteLength).toBeLessThanOrEqual(4096);
      expect(WebAssembly.validate(bytes)).toBe(true);

      const mod = getDiggingKernelWasmModule();
      expect(mod).toBeInstanceOf(WebAssembly.Module);
      if (mod) {
        expect(WebAssembly.Module.imports(mod)).toEqual([]);
      }
      expect(isDiggingWasmAvailable()).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }

    // Pre-warm @arcward/detmath & @arcward/worldgen before stubbing WebAssembly = undefined
    // so only the digging WASM runtime initializes cold with WebAssembly missing.
    const { spec } = ringSpecFromName('dig-wasm-fallback', presets.small);
    const ctx = ringContext(spec);
    const h = heightAt(ctx, 2, 12, 0);
    const view = { pos: { ts0: 2, s: 12, u: 0, h: h + 1.7 }, yaw: 0, pitch: -0.6 };
    const refHit = digRaycastViewTs(ctx, null, view, MAX_DIG_REACH_M);

    // Verify clean pure-TS fallback when global WebAssembly is unavailable.
    resetDiggingWasmRuntimeForTest();
    try {
      vi.stubGlobal('WebAssembly', undefined);
      expect(getDiggingKernelWasmModule()).toBeNull();
      expect(isDiggingWasmAvailable()).toBe(false);

      const fallbackHit = digRaycastView(ctx, null, view, MAX_DIG_REACH_M);
      expect(fallbackHit).toEqual(refHit);
    } finally {
      vi.unstubAllGlobals();
      resetDiggingWasmRuntimeForTest();
    }
    expect(isDiggingWasmAvailable()).toBe(true);
  });

  it('matches viewDirection, bandRaySpan, and @arcward/core normalisePos bit-accurately incl. seam wrap, NaN, and -0', () => {
    const angles = [
      0,
      -0,
      Math.PI * 0.25,
      Math.PI * 0.5,
      -Math.PI * 0.75,
      12.3456789,
      -1234.5,
      1e5,
      -1e5,
      5e8,
    ];
    for (const yaw of angles) {
      for (const pitch of [-1.4, -0.5, -0, 0, 0.5, 1.4, 5e8]) {
        const w = viewDirectionWasm(yaw, pitch);
        const t = viewDirection(yaw, pitch);
        expect(w).not.toBeNull();
        if (!w) continue;
        expect(Math.abs(w[0] - t[0])).toBeLessThanOrEqual(1e-14);
        expect(Math.abs(w[1] - t[1])).toBeLessThanOrEqual(1e-14);
        expect(Math.abs(w[2] - t[2])).toBeLessThanOrEqual(1e-14);
      }
    }
    // |angle| >= 1e9 signals JS fallback cleanly while preserving exact results via digRaycastView.
    expect(viewDirectionWasm(2e9, 0)).toBeNull();
    expect(viewDirectionWasm(Number.NaN, 0)).toBeNull();

    // Band clipping edge cases incl. du = 0 / -0 / grazing rim.
    for (const [u0, du, halfW, maxD] of [
      [0, 0, 1000, 16],
      [-0, -0, 1000, 16],
      [995, 0.5, 1000, 16],
      [1005, -0.5, 1000, 16],
      [1005, 0.5, 1000, 16],
      [1005, 1e-13, 1000, 16],
    ] as const) {
      const wSpan = bandRaySpanWasm(u0, du, halfW, maxD);
      const tSpan =
        Math.abs(du) <= 1e-12
          ? Math.abs(u0) <= halfW
            ? [0, maxD]
            : null
          : (() => {
              const tLo = (-halfW - u0) / du;
              const tHi = (halfW - u0) / du;
              const tStart = Math.max(0, Math.min(tLo, tHi));
              const tEnd = Math.min(maxD, Math.max(tLo, tHi));
              return tEnd > tStart ? [tStart, tEnd] : null;
            })();
      expect(wSpan).toEqual(tSpan);
    }

    // 0-ULP Object.is parity on normalisePos across all 5 ring classes incl. s < 0, seam wrap, -0, huge ts0.
    for (const presetName of ['small', 'tuned', 'bishop', 'orbital', 'great'] as const) {
      const { spec } = ringSpecFromName(`norm-${presetName}`, presets[presetName]);
      const C = spec.circumferenceM;
      const tiles = C / TILE_BASE_M;
      const samples: RingPos[] = [
        { ts0: 0, s: 0, u: 0, h: 0 },
        { ts0: -0, s: -0, u: -0, h: -0 },
        { ts0: 0, s: -1e-15, u: 12.5, h: 10 },
        { ts0: 0, s: -70, u: -300, h: 42 },
        { ts0: tiles - 1, s: 65.25, u: 15, h: 5 },
        { ts0: tiles + 3.5, s: 129.75, u: -8, h: -4 },
        { ts0: 1e308, s: 12, u: 0, h: 1 },
      ];
      for (const pos of samples) {
        const w = normalisePosWasm(pos, C);
        const t = normalisePos(pos, C);
        expect(w).not.toBeNull();
        if (!w) continue;
        expect(Object.is(w.ts0, t.ts0)).toBe(true);
        expect(Object.is(w.s, t.s)).toBe(true);
        expect(Object.is(w.u, t.u)).toBe(true);
        expect(Object.is(w.h, t.h)).toBe(true);
      }
    }
  });

  it('matches digRaycastViewTs across ground, edited volume, rim clip, ts0=0 wrap, NaN/Inf/-0, and chunked batches (>512)', () => {
    const { spec } = ringSpecFromName('dig-wasm-diff', presets.great);
    const ctx = ringContext(spec);
    const baseH = heightAt(ctx, 0, 0.25, 0);
    const world = createWorld([DIGGING_FLAG]);
    setRing(world, spec, { ts0: 0, s: 0.25, u: 0, h: baseH + 2 }, [0, -0.7]);
    applyDigOp(
      world,
      {
        kind: 'dig',
        centre: { ts0: 0, s: 0.25, u: 0, h: baseH },
        radiusM: 2.5,
        strength: 1,
      },
      { ignoreCadence: true },
    );
    const store = getActiveDigVolume(world)?.store ?? createVolumeStore(ctx);

    const halfW = spec.widthM * 0.5;
    const views = [
      // ts0=0 seam + volume pit hit
      { pos: { ts0: ctx.tilesAround0 - 1, s: 63.6, u: 0, h: baseH + 1.8 }, yaw: 0, pitch: -0.7 },
      // Crossing back across ts0=0
      { pos: { ts0: 0, s: 0.2, u: 0, h: baseH + 1.8 }, yaw: Math.PI, pitch: -0.6 },
      // Sky miss
      { pos: { ts0: 2, s: 10, u: 0, h: baseH + 1.8 }, yaw: 0.4, pitch: 0.9 },
      // Outside rim looking in (clipped tStart > 0) vs looking out (band miss)
      {
        pos: { ts0: 4, s: 20, u: halfW + 2, h: heightAt(ctx, 4, 20, halfW - 1) + 1.5 },
        yaw: -Math.PI * 0.5,
        pitch: -0.4,
      },
      { pos: { ts0: 4, s: 20, u: halfW + 2, h: baseH + 5 }, yaw: Math.PI * 0.5, pitch: -0.2 },
      // Large angle >= 1e9 fallback + non-finite guards + -0
      { pos: { ts0: 0, s: 0, u: -0, h: baseH + 2 }, yaw: 2e9, pitch: -0.5 },
      { pos: { ts0: 0, s: Number.NaN, u: 0, h: baseH }, yaw: 0, pitch: -0.5 },
      { pos: { ts0: 0, s: 5, u: Number.POSITIVE_INFINITY, h: baseH }, yaw: 0, pitch: -0.5 },
      { pos: { ts0: 0, s: 5, u: 0, h: baseH }, yaw: Number.NaN, pitch: -0.5 },
    ];

    for (const view of views) {
      setDiggingWasmForceFallbackForTest(false);
      const wasmHit = digRaycastView(ctx, store, view, MAX_DIG_REACH_M);
      setDiggingWasmForceFallbackForTest(true);
      const forcedTsHit = digRaycastView(ctx, store, view, MAX_DIG_REACH_M);
      const refTsHit = digRaycastViewTs(ctx, store, view, MAX_DIG_REACH_M);
      expect(forcedTsHit).toEqual(refTsHit);
      expect(wasmHit.hit).toBe(refTsHit.hit);
      expect(wasmHit.material).toBe(refTsHit.material);
      expect(wasmHit.hitFoundation).toBe(refTsHit.hitFoundation);
      expect(Math.abs(wasmHit.distM - refTsHit.distM)).toBeLessThanOrEqual(1e-12);
      assertPosClose(wasmHit.pos, refTsHit.pos, 'pos');
      assertPosClose(wasmHit.digAnchor, refTsHit.digAnchor, 'digAnchor');
      assertPosClose(wasmHit.placeAnchor, refTsHit.placeAnchor, 'placeAnchor');
    }
    setDiggingWasmForceFallbackForTest(false);

    // Chunked batch (> 512 static arena boundary -> 1,037 items).
    const count = 1037;
    const ts0In = new Float64Array(count);
    const sIn = new Float64Array(count);
    const uIn = new Float64Array(count);
    const hIn = new Float64Array(count);
    const yawIn = new Float64Array(count);
    const pitchIn = new Float64Array(count);
    for (let i = 0; i < count; i++) {
      ts0In[i] = i % 3 === 0 ? ctx.tilesAround0 - 1 : i % 11;
      sIn[i] = (i % 7) * 19.5 - 30;
      uIn[i] = i % 5 === 0 ? halfW + 3 : (i % 200) - 100;
      hIn[i] = 10 + (i % 20);
      yawIn[i] = i === 777 ? 2e9 : ((i * 0.37) % (Math.PI * 2)) - Math.PI;
      pitchIn[i] = -1.2 + (i % 24) * 0.1;
    }

    const nTs0W = new Float64Array(count);
    const nSW = new Float64Array(count);
    const nUW = new Float64Array(count);
    const nHW = new Float64Array(count);
    const nTs0T = new Float64Array(count);
    const nST = new Float64Array(count);
    const nUT = new Float64Array(count);
    const nHT = new Float64Array(count);
    expect(
      normalisePosBatch(ts0In, sIn, uIn, hIn, spec.circumferenceM, count, nTs0W, nSW, nUW, nHW),
    ).toBe(true);
    normalisePosBatchTs(ts0In, sIn, uIn, hIn, spec.circumferenceM, count, nTs0T, nST, nUT, nHT);
    expect(nTs0W).toEqual(nTs0T);
    expect(nSW).toEqual(nST);
    expect(nUW).toEqual(nUT);
    expect(nHW).toEqual(nHT);

    const wDir = new Float64Array(count * 3);
    const wTStart = new Float64Array(count);
    const wSegLen = new Float64Array(count);
    const wStart = new Float64Array(count * 4);
    const wSt = new Int32Array(count);
    const tDir = new Float64Array(count * 3);
    const tTStart = new Float64Array(count);
    const tSegLen = new Float64Array(count);
    const tStart = new Float64Array(count * 4);
    const tSt = new Int32Array(count);

    expect(
      prepareDigRayBatch(
        ts0In,
        sIn,
        uIn,
        hIn,
        yawIn,
        pitchIn,
        MAX_DIG_REACH_M,
        spec.circumferenceM,
        halfW,
        count,
        wDir,
        wTStart,
        wSegLen,
        wStart,
        wSt,
      ),
    ).toBe(true);
    prepareDigRayBatchTs(
      ts0In,
      sIn,
      uIn,
      hIn,
      yawIn,
      pitchIn,
      MAX_DIG_REACH_M,
      spec.circumferenceM,
      halfW,
      count,
      tDir,
      tTStart,
      tSegLen,
      tStart,
      tSt,
    );
    expect(wSt).toEqual(tSt);
    for (let i = 0; i < count; i++) {
      if (tSt[i] === 0) continue;
      expect(Math.abs((wTStart[i] as number) - (tTStart[i] as number))).toBeLessThanOrEqual(1e-13);
      expect(Math.abs((wSegLen[i] as number) - (tSegLen[i] as number))).toBeLessThanOrEqual(1e-13);
      for (let d = 0; d < 3; d++) {
        expect(
          Math.abs((wDir[i * 3 + d] as number) - (tDir[i * 3 + d] as number)),
        ).toBeLessThanOrEqual(1e-14);
      }
      expect(wStart[i * 4]).toBe(tStart[i * 4]);
      for (let c = 1; c < 4; c++) {
        expect(
          Math.abs((wStart[i * 4 + c] as number) - (tStart[i * 4 + c] as number)),
        ).toBeLessThanOrEqual(1e-12);
      }
    }
  });

  it('meets Rule-9 measureBudget caps and logs WASM vs Pure-TS speedups for 512-ray batch and single-ray prep', async () => {
    const { spec } = ringSpecFromName('dig-wasm-bench', presets.small);
    const C = spec.circumferenceM;
    const halfW = spec.widthM * 0.5;
    const N = 512;
    const ts0 = new Float64Array(N);
    const s = new Float64Array(N);
    const u = new Float64Array(N);
    const h = new Float64Array(N);
    const yaw = new Float64Array(N);
    const pitch = new Float64Array(N);
    for (let i = 0; i < N; i++) {
      ts0[i] = i % 17;
      s[i] = (i * 7.5) % 90;
      u[i] = (i % 500) - 250;
      h[i] = 12;
      yaw[i] = (i * 0.13) % (Math.PI * 2);
      pitch[i] = -0.8 + (i % 16) * 0.1;
    }

    const outDir = new Float64Array(N * 3);
    const outTStart = new Float64Array(N);
    const outSegLen = new Float64Array(N);
    const outStartPos = new Float64Array(N * 4);
    const outStatus = new Int32Array(N);
    const nTs0 = new Float64Array(N);
    const nS = new Float64Array(N);
    const nU = new Float64Array(N);
    const nH = new Float64Array(N);
    let sink = 0;

    const mPrepTs = await measureBudget(
      () => {
        prepareDigRayBatchTs(
          ts0,
          s,
          u,
          h,
          yaw,
          pitch,
          MAX_DIG_REACH_M,
          C,
          halfW,
          N,
          outDir,
          outTStart,
          outSegLen,
          outStartPos,
          outStatus,
        );
        sink += outSegLen[0] as number;
      },
      { rounds: 6, warmups: 2, pauseMs: 10 },
    );
    const mPrepWasm = await measureBudget(
      () => {
        prepareDigRayBatch(
          ts0,
          s,
          u,
          h,
          yaw,
          pitch,
          MAX_DIG_REACH_M,
          C,
          halfW,
          N,
          outDir,
          outTStart,
          outSegLen,
          outStartPos,
          outStatus,
        );
        sink += outSegLen[0] as number;
      },
      { rounds: 6, warmups: 2, pauseMs: 10 },
    );

    const mNormTs = await measureBudget(
      () => {
        normalisePosBatchTs(ts0, s, u, h, C, N, nTs0, nS, nU, nH);
        sink += nS[0] as number;
      },
      { rounds: 6, warmups: 2, pauseMs: 10 },
    );
    const mNormWasm = await measureBudget(
      () => {
        normalisePosBatch(ts0, s, u, h, C, N, nTs0, nS, nU, nH);
        sink += nS[0] as number;
      },
      { rounds: 6, warmups: 2, pauseMs: 10 },
    );

    console.info(
      `[digging-wasm] prepareDigRayBatch(512): wasm=${mPrepWasm.normalisedMs.toFixed(4)} ms vs ts=${mPrepTs.normalisedMs.toFixed(4)} ms (${(mPrepTs.normalisedMs / Math.max(mPrepWasm.normalisedMs, 1e-9)).toFixed(2)}x, factor=${mPrepWasm.runnerFactor.toFixed(2)})`,
    );
    console.info(
      `[digging-wasm] normalisePosBatch(512): wasm=${mNormWasm.normalisedMs.toFixed(4)} ms vs ts=${mNormTs.normalisedMs.toFixed(4)} ms (${(mNormTs.normalisedMs / Math.max(mNormWasm.normalisedMs, 1e-9)).toFixed(2)}x, factor=${mNormWasm.runnerFactor.toFixed(2)})`,
    );

    expect(Number.isFinite(sink)).toBe(true);
    // Real budget: <= 0.15 ms for 512-ray WASM prepareDigRayBatch (CI 10x limit = 1.5 ms per AGENTS.md rule 9).
    expect(mPrepWasm.normalisedMs).toBeLessThan(1.5);
    // Real budget: <= 0.05 ms for 512-item WASM normalisePosBatch (CI 10x limit = 0.5 ms per AGENTS.md rule 9).
    expect(mNormWasm.normalisedMs).toBeLessThan(0.5);
  });
});

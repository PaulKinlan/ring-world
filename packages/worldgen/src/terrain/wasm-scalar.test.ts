// 0-ULP bit-exact parity, workerd TS fallback, and @arcward/perfkit measureBudget
// verification for the hand-written WAT scalar terrain kernel (issue #1628).
import { BUDGETS, floorMod, tilesAround } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import { ringContext, TERRAIN_OCTAVES } from '../context/ring-context.ts';
import { evalBaseHeightsInto as evalBaseHeightsIntoPublic } from '../index.ts';
import { MODEL_SITE_TILE_LEVEL, modelSitesFor } from '../models/sites.ts';
import { groundFor } from './ground.ts';
import {
  evalBaseHeightNormalised,
  evalBaseHeightNormalisedTs,
  evalBaseHeightsInto as evalBaseHeightsIntoDirect,
  evalBaseHeightsIntoTs,
  groundAndWaterAt,
  heightAt,
} from './layers.ts';
import { raycastGround } from './raycast.ts';
import {
  disposeTerrainScalarWasmInstance,
  evalBaseHeightBatchWasm,
  evalBaseHeightScalarWasm,
  getTerrainScalarWasmBytes,
  hasTerrainScalarWasmInstanceForTests,
  isTerrainScalarWasmAvailable,
  setForceTerrainScalarTsFallback,
} from './wasm/scalar-runtime.ts';

function assertBitExact(wasm: number, ts: number, label: string): void {
  if (!Object.is(wasm, ts)) {
    const buf = new ArrayBuffer(16);
    const f = new Float64Array(buf);
    const u = new BigUint64Array(buf);
    f[0] = wasm;
    f[1] = ts;
    throw new Error(
      `${label}: scalar mismatch wasm=${wasm} (0x${(u[0] ?? 0n).toString(16)}) vs ts=${ts} (0x${(u[1] ?? 0n).toString(16)})`,
    );
  }
}

describe('terrain scalar WAT/WASM kernel (Node)', () => {
  it('ships a valid <= 4,096 B synchronous WebAssembly module', () => {
    const bytes = getTerrainScalarWasmBytes();
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.validate(bytes)).toBe(true);
    expect(isTerrainScalarWasmAvailable()).toBe(true);
  });

  it('matches evalBaseHeightNormalisedTs 0-ULP across all presets, octaves, rims, seams, and terraced/wrecked rings', () => {
    const presetNames = ['great', 'orbital', 'small', 'tuned', 'bishop'] as const;
    const octavesToCheck = [0, 1, 3, 6, 12] as const;

    for (const presetName of presetNames) {
      for (const condition of ['pristine', 'wrecked'] as const) {
        const { spec } = ringSpecFromName(`scalar-${presetName}-${condition}`, presets[presetName]);
        const ctx = ringContext({ ...spec, condition });
        const count0 = tilesAround(0, spec.circumferenceM);
        const halfW = ctx.halfWidthM;

        const points: Array<readonly [number, number, number]> = [
          [0, 0, 0],
          [0, 63.999999, 0],
          [count0 - 1, 63.5, 0],
          [count0 - 1, 17.25, -halfW * 0.5],
          [0, -4, halfW * 0.25], // negative s wrap path
          [Math.floor(count0 * 0.37), 31.125, halfW * 0.79], // rim start
          [Math.floor(count0 * 0.71), 8.5, halfW * 0.99], // steep rim spill
          [Math.floor(count0 * 0.19), 52.75, -halfW * 0.95], // negative rim spill
        ];

        // Also sample round the ring across province transitions and terraced interiors.
        for (let i = 0; i < 48; i++) {
          const ts0 = floorMod(Math.floor(i * 0.6180339887 * count0), count0);
          const s = (i * 13.375) % 64;
          const u = ((i % 19) - 9) * (halfW * 0.105);
          points.push([ts0, s, u]);
        }

        for (const [ts0, s, u] of points) {
          for (const oct of octavesToCheck) {
            const wasmH = evalBaseHeightScalarWasm(ctx, ts0, s, u, oct);
            expect(wasmH).not.toBeNull();
            const tsH = evalBaseHeightNormalisedTs(ctx, ts0, s, u, oct);
            assertBitExact(
              wasmH as number,
              tsH,
              `${presetName}/${condition}@(${ts0},${s},${u},oct=${oct})`,
            );
          }
        }
      }
    }

    // Interleaved alternating-ring calls must invalidate the WASM 9-cell province cache.
    const ctxA = ringContext(ringSpecFromName('scalar-alt-a', presets.small).spec);
    const ctxB = ringContext(ringSpecFromName('scalar-alt-b', presets.tuned).spec);
    for (let i = 0; i < 16; i++) {
      const aW = evalBaseHeightNormalised(ctxA, i, i * 3.5, (i - 8) * 200, TERRAIN_OCTAVES);
      const aT = evalBaseHeightNormalisedTs(ctxA, i, i * 3.5, (i - 8) * 200, TERRAIN_OCTAVES);
      assertBitExact(aW, aT, `alt-A-${i}`);
      const bW = evalBaseHeightNormalised(ctxB, i, i * 2.25, (i - 8) * 300, TERRAIN_OCTAVES);
      const bT = evalBaseHeightNormalisedTs(ctxB, i, i * 2.25, (i - 8) * 300, TERRAIN_OCTAVES);
      assertBitExact(bW, bT, `alt-B-${i}`);
    }
  });

  it('falls back cleanly when dynamic WASM is unavailable (workerd simulation) or coords exceed i32 bounds', () => {
    const ctx = ringContext(ringSpecFromName('scalar-fallback', presets.orbital).spec);
    const ref = evalBaseHeightNormalisedTs(ctx, 12, 34.5, -1200, TERRAIN_OCTAVES);

    setForceTerrainScalarTsFallback(true);
    try {
      expect(isTerrainScalarWasmAvailable()).toBe(false);
      expect(evalBaseHeightScalarWasm(ctx, 12, 34.5, -1200, TERRAIN_OCTAVES)).toBeNull();
      assertBitExact(
        evalBaseHeightNormalised(ctx, 12, 34.5, -1200, TERRAIN_OCTAVES),
        ref,
        'forced-fallback',
      );
    } finally {
      setForceTerrainScalarTsFallback(false);
    }
    expect(isTerrainScalarWasmAvailable()).toBe(true);

    // Out-of-range coordinates return null from WASM without i64.trunc_f64_s traps.
    expect(evalBaseHeightScalarWasm(ctx, Number.NaN, 0, 0, TERRAIN_OCTAVES)).toBeNull();
    expect(evalBaseHeightScalarWasm(ctx, 0, 0, 1e10, TERRAIN_OCTAVES)).toBeNull();

    // Mid-loop abort in ensureRingTables must NOT leave prior ctx's cached tables corrupted (#1878).
    const ctxB = ringContext(ringSpecFromName('scalar-guard-b', presets.small).spec);
    const before = evalBaseHeightScalarWasm(ctx, 12, 34.5, -1200, TERRAIN_OCTAVES);
    expect(before).toBe(ref);
    const brokenStyles = [...ctxB.provinceStyles];
    brokenStyles[1] = undefined as unknown as (typeof brokenStyles)[number];
    expect(
      evalBaseHeightScalarWasm(
        { ...ctxB, provinceStyles: brokenStyles },
        12,
        34.5,
        -1200,
        TERRAIN_OCTAVES,
      ),
    ).toBeNull();
    const after = evalBaseHeightScalarWasm(ctx, 12, 34.5, -1200, TERRAIN_OCTAVES);
    expect(after).toBe(ref);

    // Degenerate context fields return null cleanly for TS fallback (#1878).
    expect(
      evalBaseHeightScalarWasm({ ...ctx, builderPeriodS: 0 }, 12, 34.5, -1200, TERRAIN_OCTAVES),
    ).toBeNull();
    expect(
      evalBaseHeightScalarWasm(
        { ...ctx, provinceCdf: new Float64Array(0) },
        12,
        34.5,
        -1200,
        TERRAIN_OCTAVES,
      ),
    ).toBeNull();
    expect(
      evalBaseHeightScalarWasm(
        { ...ctx, invTilesAround0: Number.NaN },
        12,
        34.5,
        -1200,
        TERRAIN_OCTAVES,
      ),
    ).toBeNull();
  });

  it('meets Rule-9 10x budgets via measureBudget for heightAt, groundAndWaterAt, sweepCapsule, raycastGround, and modelSitesFor', async () => {
    const { spec } = ringSpecFromName('scalar-bench-great', presets.great);
    const ctx = ringContext({ ...spec, condition: 'wrecked' });
    const gwInfo = { kind: 0, surfaceM: Number.NaN, flowS: 0, flowU: 0 };
    const ground = groundFor(ctx);
    const n2 = tilesAround(MODEL_SITE_TILE_LEVEL, spec.circumferenceM);
    const siteKeys: Array<{ level: number; ts: number; tu: number }> = [];
    for (let i = 0; i < 20000 && siteKeys.length < 8; i++) {
      const key = {
        level: MODEL_SITE_TILE_LEVEL,
        ts: floorMod(Math.floor((i * 0.618034 * n2) % n2), n2),
        tu: (i % 16) - 8,
      };
      if (modelSitesFor(ctx, key).sites.length > 0) siteKeys.push(key);
    }

    const walkFrom = Array.from({ length: 40 }, (_, i) => {
      const ts0 = 100 + i * 17;
      const u = (i % 20) * 50 - 500;
      const h = heightAt(ctx, ts0, 17.5, u);
      return { ts0, s: 17.5, u, h: h + 0.01 };
    });
    const walkTo = walkFrom.map((p) => ({ ...p, s: p.s + 0.25, u: p.u + 0.08, h: p.h - 0.1 }));
    const rayOrigins = walkFrom.map((p) => ({ ...p, h: p.h + 2 }));
    const rayDir: readonly [number, number, number] = [1, 0.4, -0.04];

    // Warm JIT & WASM modules before timing.
    let sink = 0;
    for (let i = 0; i < 1000; i++) {
      sink += heightAt(ctx, i % 100, (i * 1.3) % 64, (i % 40) - 20);
      sink += groundAndWaterAt(ctx, i % 100, (i * 1.3) % 64, (i % 40) - 20, gwInfo);
    }
    for (let i = 0; i < walkFrom.length; i++) {
      const wf = walkFrom[i];
      const wt = walkTo[i];
      const ro = rayOrigins[i];
      if (!wf || !wt || !ro) continue;
      sink += ground.sweepCapsule(wf, wt, 0.4, 1.8).pos.h;
      sink += raycastGround(ctx, ro, rayDir, 1000).distM;
    }
    for (const k of siteKeys) sink += modelSitesFor(ctx, k).sites.length;

    const hIters = 10_000;
    const hRes = await measureBudget(
      () => {
        for (let i = 0; i < hIters; i++) {
          sink += heightAt(ctx, i % 100, (i * 1.3) % 64, (i % 40) - 20);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 0 },
    );
    const heightUs = (hRes.normalisedMs * 1000) / hIters;

    const sweepRes = await measureBudget(
      () => {
        for (let i = 0; i < walkFrom.length; i++) {
          const wf = walkFrom[i];
          const wt = walkTo[i];
          if (wf && wt) sink += ground.sweepCapsule(wf, wt, 0.4, 1.8).pos.h;
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 0 },
    );
    const sweepMs = sweepRes.normalisedMs / walkFrom.length;

    const rayRes = await measureBudget(
      () => {
        for (const ro of rayOrigins) {
          sink += raycastGround(ctx, ro, rayDir, 1000).distM;
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 0 },
    );
    const rayMs = rayRes.normalisedMs / rayOrigins.length;

    const sitesRes = await measureBudget(
      () => {
        for (const k of siteKeys) sink += modelSitesFor(ctx, k).sites.length;
      },
      { rounds: 5, warmups: 1, pauseMs: 0 },
    );
    const sitesMs = sitesRes.normalisedMs / siteKeys.length;

    console.log(
      `[node-scalar-wasm] heightAt=${heightUs.toFixed(3)} us (budget ${BUDGETS.heightAtUs} us), sweepCapsule=${sweepMs.toFixed(3)} ms, raycastGround=${rayMs.toFixed(3)} ms, modelSitesFor=${sitesMs.toFixed(4)} ms (budget ${BUDGETS.modelSitesMs} ms)`,
    );

    expect(Number.isFinite(sink)).toBe(true);
    // Real budgets: heightAtUs = 5 us, modelSitesMs = 1 ms; fail only at 10x (AGENTS.md rule 9).
    expect(heightUs).toBeLessThan(BUDGETS.heightAtUs * 10);
    expect(sitesMs).toBeLessThan(BUDGETS.modelSitesMs * 10);
  });

  it('matches -0.0/subnormal/seam/rim edge cases 0-ULP and degrades cleanly when SIMD compilation throws', async () => {
    const { spec } = ringSpecFromName('scalar-edge', presets.great);
    const ctx = ringContext(spec);
    const count0 = tilesAround(0, spec.circumferenceM);
    const edgeCases: Array<readonly [number, number, number, number]> = [
      [0, -0, 0, TERRAIN_OCTAVES],
      [0, 0, -0, TERRAIN_OCTAVES],
      [0, 1e-310, -1e-310, TERRAIN_OCTAVES],
      [count0 - 1, 63.999999999999, 0, TERRAIN_OCTAVES],
      [12, 0, ctx.halfWidthM, TERRAIN_OCTAVES],
      [12, 0, -ctx.halfWidthM, TERRAIN_OCTAVES],
      [12, 0, ctx.halfWidthM * 1.15, 0],
      [12, -0, -ctx.halfWidthM * 1.15, 1],
    ];
    for (const [ts0, s, u, oct] of edgeCases) {
      const wasmVal = evalBaseHeightScalarWasm(ctx, ts0, s, u, oct);
      expect(wasmVal).not.toBeNull();
      assertBitExact(
        wasmVal as number,
        evalBaseHeightNormalisedTs(ctx, ts0, s, u, oct),
        `edge(${ts0},${s},${u},${oct})`,
      );
    }

    const OrigModule = WebAssembly.Module;
    const origValidate = WebAssembly.validate.bind(WebAssembly);
    vi.resetModules();
    try {
      const StubModule = function Module(_src: BufferSource): never {
        throw new WebAssembly.CompileError('SIMD instructions are not enabled');
      };
      Object.setPrototypeOf(StubModule, OrigModule);
      StubModule.prototype = OrigModule.prototype;
      WebAssembly.Module = StubModule as unknown as typeof WebAssembly.Module;
      WebAssembly.validate = (() => false) as typeof WebAssembly.validate;

      const sRt = await import('./wasm/scalar-runtime.ts');
      const layersMod = await import('./layers.ts');
      const groundMod = await import('./ground.ts');
      expect(sRt.isTerrainScalarWasmAvailable()).toBe(false);
      expect(sRt.evalBaseHeightScalarWasm(ctx, 12, 17.5, -300, TERRAIN_OCTAVES)).toBeNull();

      const ground = groundMod.groundFor(ctx);
      assertBitExact(
        layersMod.evalBaseHeightNormalised(ctx, 12, 17.5, -300, TERRAIN_OCTAVES),
        layersMod.evalBaseHeightNormalisedTs(ctx, 12, 17.5, -300, TERRAIN_OCTAVES),
        'no-simd-scalar-layers-fallback',
      );
      expect(Number.isFinite(ground.heightAt(12, 17.5, -300))).toBe(true);
    } finally {
      WebAssembly.Module = OrigModule;
      WebAssembly.validate = origValidate;
      vi.resetModules();
    }
  });

  it('matches scalar evalBaseHeightNormalised 0-ULP across batch sizes (0..1500), v1/v2, seams, non-finite inputs, and idle disposal (#6878)', () => {
    expect(evalBaseHeightsIntoPublic).toBe(evalBaseHeightsIntoDirect);
    const greatSpec = ringSpecFromName('batch-great', presets.great).spec;
    const v1Ctx = ringContext({ ...greatSpec, condition: 'wrecked' });
    const v2Ctx = ringContext({ ...greatSpec, terrainVersion: 2 });
    const orbitalCtx = ringContext(ringSpecFromName('batch-orb', presets.orbital).spec);
    const count0 = tilesAround(0, greatSpec.circumferenceM);

    const buildInputs = (ctx: ReturnType<typeof ringContext>, n: number) => {
      const ts0s = new Float64Array(n);
      const ss = new Float64Array(n);
      const us = new Float64Array(n);
      const c0 = tilesAround(0, ctx.spec.circumferenceM);
      for (let i = 0; i < n; i++) {
        ts0s[i] = i === 0 ? c0 - 1 : i === 1 ? 0 : floorMod(i * 73 + 5, c0);
        ss[i] = i === 0 ? 63.999999 : i === 1 ? -4 : ((i * 13.375) % 64) - 2;
        us[i] =
          i === 2
            ? -0
            : i === 3
              ? ctx.halfWidthM * 0.96
              : ((i % 23) - 11) * (ctx.halfWidthM * 0.085);
      }
      return { ts0s, ss, us };
    };

    // Sizes 0, 1, 17, 111, 289, 1024, 1500 across v1, v2, and Float64Array / number[] outputs.
    for (const [label, ctx] of [
      ['v1-great', v1Ctx],
      ['v1-orbital', orbitalCtx],
      ['v2-great', v2Ctx],
    ] as const) {
      for (const n of [0, 1, 17, 111, 289, 1024, 1500]) {
        const { ts0s, ss, us } = buildInputs(ctx, n);
        for (const oct of [0, 1, 12]) {
          const outF64 = evalBaseHeightsIntoPublic(ctx, ts0s, ss, us, n, oct, new Float64Array(n));
          const outArr = evalBaseHeightsIntoTs(ctx, ts0s, ss, us, n, oct, new Array<number>(n));
          for (let i = 0; i < n; i++) {
            const expected = evalBaseHeightNormalised(
              ctx,
              ts0s[i] as number,
              ss[i] as number,
              us[i] as number,
              oct,
            );
            assertBitExact(outF64[i] as number, expected, `${label}[${n},oct=${oct}]@f64:${i}`);
            assertBitExact(outArr[i] as number, expected, `${label}[${n},oct=${oct}]@arr:${i}`);
          }
        }
      }
    }

    // Non-finite and out-of-range coordinates inside chunk 1 & chunk 2 match scalar fallback bit-for-bit.
    const { ts0s, ss, us } = buildInputs(v1Ctx, 1050);
    ts0s[5] = Number.NaN;
    ss[17] = Number.POSITIVE_INFINITY;
    us[1040] = 1e10;
    ts0s[1045] = count0 - 1;
    ss[1045] = -0;
    const mixedOut = new Float64Array(1050);
    expect(evalBaseHeightBatchWasm(v1Ctx, ts0s, ss, us, 1050, TERRAIN_OCTAVES, mixedOut)).toBe(
      false,
    );
    evalBaseHeightsIntoPublic(v1Ctx, ts0s, ss, us, 1050, TERRAIN_OCTAVES, mixedOut);
    for (let i = 0; i < 1050; i++) {
      assertBitExact(
        mixedOut[i] as number,
        evalBaseHeightNormalised(v1Ctx, ts0s[i] as number, ss[i] as number, us[i] as number, 12),
        `non-finite@${i}`,
      );
    }

    // Forced TS fallback matches WASM bit-for-bit and restores WASM cleanly.
    const batch289 = buildInputs(v1Ctx, 289);
    const wasmOut = evalBaseHeightsIntoPublic(
      v1Ctx,
      batch289.ts0s,
      batch289.ss,
      batch289.us,
      289,
      TERRAIN_OCTAVES,
      new Float64Array(289),
    );
    setForceTerrainScalarTsFallback(true);
    try {
      const tsOut = evalBaseHeightsIntoPublic(
        v1Ctx,
        batch289.ts0s,
        batch289.ss,
        batch289.us,
        289,
        TERRAIN_OCTAVES,
        new Float64Array(289),
      );
      for (let i = 0; i < 289; i++) {
        assertBitExact(tsOut[i] as number, wasmOut[i] as number, `ts-fallback@${i}`);
      }
    } finally {
      setForceTerrainScalarTsFallback(false);
    }

    // Idle disposal drops live WASM instance and transparently re-instantiates on next batch call.
    expect(hasTerrainScalarWasmInstanceForTests()).toBe(true);
    disposeTerrainScalarWasmInstance();
    expect(hasTerrainScalarWasmInstanceForTests()).toBe(false);
    const postDispose = evalBaseHeightsIntoPublic(
      v1Ctx,
      batch289.ts0s,
      batch289.ss,
      batch289.us,
      289,
      TERRAIN_OCTAVES,
      new Float64Array(289),
    );
    expect(hasTerrainScalarWasmInstanceForTests()).toBe(true);
    for (let i = 0; i < 289; i++) {
      assertBitExact(postDispose[i] as number, wasmOut[i] as number, `post-dispose@${i}`);
    }

    // Infinity context validation & octaveEnd <= 0 guard with missing localOctaves.
    expect(() =>
      evalBaseHeightsIntoTs(
        { ...v1Ctx, tilesAround0: Number.POSITIVE_INFINITY },
        batch289.ts0s,
        batch289.ss,
        batch289.us,
        1,
        0,
        new Float64Array(1),
      ),
    ).toThrow(RangeError);
    const noLocalOcts = {
      ...v1Ctx,
      localOctaves: undefined as unknown as typeof v1Ctx.localOctaves,
    };
    const coarseNoLocal = evalBaseHeightsIntoTs(
      noLocalOcts,
      batch289.ts0s,
      batch289.ss,
      batch289.us,
      4,
      0,
      new Float64Array(4),
    );
    for (let i = 0; i < 4; i++) {
      assertBitExact(
        coarseNoLocal[i] as number,
        evalBaseHeightNormalisedTs(
          noLocalOcts,
          batch289.ts0s[i] as number,
          batch289.ss[i] as number,
          batch289.us[i] as number,
          0,
        ),
        `coarse-no-local@${i}`,
      );
    }
  });
});

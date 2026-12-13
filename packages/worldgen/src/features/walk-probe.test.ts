import { clamp } from '@arcward/detmath';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import {
  createProvinceBlend,
  ringContext,
  sampleProvinceInto,
  TERRAIN_OCTAVES,
} from '../context/ring-context.ts';
import { evalBaseHeightNormalised } from '../terrain/layers.ts';
import { createCarveSet, gatherRegion } from '../water/carve/valley.ts';
import {
  makeNormPos,
  probeAdjacentWaterM,
  probeStandableAbs,
  snapToStandableNear,
} from './probe.ts';
import {
  probeAdjacentWaterInSet,
  probeStandableInSet,
  snapToStandableNearInSet,
} from './walk-probe.ts';
import {
  evalWalkBase5Wasm,
  getWalkBase5KernelWasmBytes,
  isWalkBase5WasmAvailable,
  setForceWalkBase5TsFallback,
} from './walk-wasm/index.ts';
import { featuresNear } from './walking.ts';

const PRESET_NAMES = ['small', 'tuned', 'orbital', 'bishop', 'great'] as const;

describe('walking feature disk-gather & zero-import walk-base5 WASM kernel', () => {
  it('compiles walk-base5-kernel.wasm cleanly under 4,096 B with zero WASM imports', () => {
    const bytes = getWalkBase5KernelWasmBytes();
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.validate(bytes)).toBe(true);
    const mod = new WebAssembly.Module(bytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    expect(isWalkBase5WasmAvailable()).toBe(true);
  });

  it('matches 5x evalBaseHeightNormalised + sampleProvinceInto 0-ULP (Object.is) across all 5 ring presets', () => {
    const out = new Float64Array(7);
    const blend = createProvinceBlend();
    for (const presetName of PRESET_NAMES) {
      const { spec } = ringSpecFromName(`walk-b5-${presetName}`, presets[presetName]);
      const ctx = ringContext(spec);
      const uMax = Math.max(4, ctx.halfWidthM - 2);
      const samplePoints: Array<{ ts0: number; s: number; u: number }> = [
        // Negative/positive s seam wraps and rim-wall zones (> 0.78 * halfWidthM)
        { ts0: 0, s: 0.25, u: 0 },
        { ts0: ctx.tilesAround0 - 1, s: 63.75, u: -uMax * 0.9 },
        { ts0: 17 % ctx.tilesAround0, s: 31.5, u: uMax * 0.85 },
      ];
      for (let i = 0; i < 40; i++) {
        const absS = ((i * 7919) % Math.max(100, Math.floor(spec.circumferenceM * 0.8))) + 12.37;
        const u = clamp((((i * 37) % 200) - 100) * (uMax * 0.0095), -uMax, uMax);
        const pos = makeNormPos(ctx, absS, u, 0);
        samplePoints.push({ ts0: pos.ts0, s: pos.s, u: pos.u });
      }

      for (const pt of samplePoints) {
        const status = evalWalkBase5Wasm(ctx, pt.ts0, pt.s, pt.u, -1e9, false, out);
        expect(status).toBe(1);

        const hC = evalBaseHeightNormalised(ctx, pt.ts0, pt.s, pt.u, TERRAIN_OCTAVES);
        const hPS = evalBaseHeightNormalised(ctx, pt.ts0, pt.s + 0.5, pt.u, TERRAIN_OCTAVES);
        const hMS = evalBaseHeightNormalised(ctx, pt.ts0, pt.s - 0.5, pt.u, TERRAIN_OCTAVES);
        const hPU = evalBaseHeightNormalised(ctx, pt.ts0, pt.s, pt.u + 0.5, TERRAIN_OCTAVES);
        const hMU = evalBaseHeightNormalised(ctx, pt.ts0, pt.s, pt.u - 0.5, TERRAIN_OCTAVES);

        let sNorm = (pt.ts0 + pt.s / 64) * ctx.invTilesAround0;
        if (sNorm >= 1) sNorm = 0;
        sampleProvinceInto(ctx, sNorm, pt.u * ctx.invHalfWidthM, blend);

        expect(Object.is(out[0], hC)).toBe(true);
        expect(Object.is(out[1], hPS)).toBe(true);
        expect(Object.is(out[2], hMS)).toBe(true);
        expect(Object.is(out[3], hPU)).toBe(true);
        expect(Object.is(out[4], hMU)).toBe(true);
        expect(Object.is(out[5], blend.heightAmplitudeM)).toBe(true);
        expect(Object.is(out[6], blend.ridgeWeight)).toBe(true);
      }
    }
  });

  it('enforces exact underwater (status=2) and dry steep (status=3) early exits without false positives', () => {
    const out = new Float64Array(7);
    const { spec } = ringSpecFromName('walk-exit', presets.small);
    const ctx = ringContext(spec);
    let sawUnderwater = false;
    let sawSteep = false;
    for (let i = 0; i < 400; i++) {
      const absS = i * 190 + 15;
      const u = (((i * 23) % 100) - 50) * (ctx.halfWidthM * 0.018);
      const pos = makeNormPos(ctx, absS, u, 0);
      const st = evalWalkBase5Wasm(ctx, pos.ts0, pos.s, pos.u, ctx.waterLevelM + 0.08, true, out);
      const tsC = evalBaseHeightNormalised(ctx, pos.ts0, pos.s, pos.u, TERRAIN_OCTAVES);
      if (st === 2) {
        sawUnderwater = true;
        expect(tsC <= ctx.waterLevelM + 0.08).toBe(true);
        expect(Object.is(out[0], tsC)).toBe(true);
      } else if (st === 3) {
        sawSteep = true;
        const tsPS = evalBaseHeightNormalised(ctx, pos.ts0, pos.s + 0.5, pos.u, TERRAIN_OCTAVES);
        const tsMS = evalBaseHeightNormalised(ctx, pos.ts0, pos.s - 0.5, pos.u, TERRAIN_OCTAVES);
        expect(Math.abs(tsPS - tsMS)).toBeGreaterThan(0.88);
      }
    }
    expect(sawUnderwater).toBe(true);
    expect(sawSteep).toBe(true);
  });

  it('matches probeStandableAbs, snapToStandableNear, and probeAdjacentWaterM bit-for-bit across CarveSet & TS fallback', () => {
    const carveSet = createCarveSet();
    for (const presetName of ['small', 'bishop', 'great'] as const) {
      const { spec } = ringSpecFromName(`walk-inset-${presetName}`, presets[presetName]);
      const ctx = ringContext(spec);
      const centerS = presetName === 'great' ? 320_000 : 8_000;
      gatherRegion(ctx, centerS, 1400, -1400, 1400, carveSet);

      for (let i = 0; i < 24; i++) {
        const absS = centerS - 900 + i * 77;
        const u = ((i % 7) - 3) * 180;
        const refProbe = probeStandableAbs(ctx, absS, u);
        const inSetProbe = probeStandableInSet(ctx, carveSet, absS, u);
        expect(inSetProbe).toEqual(refProbe);

        const refSnap = snapToStandableNear(
          ctx,
          absS,
          u,
          centerS - 1100,
          centerS + 1100,
          -1200,
          1200,
          18,
        );
        const inSetSnap = snapToStandableNearInSet(
          ctx,
          carveSet,
          absS,
          u,
          centerS - 1100,
          centerS + 1100,
          -1200,
          1200,
          18,
        );
        expect(inSetSnap).toEqual(refSnap);

        const refWater = probeAdjacentWaterM(ctx, absS, u, 28);
        const inSetWater = probeAdjacentWaterInSet(ctx, carveSet, absS, u, 28);
        expect(Object.is(inSetWater, refWater)).toBe(true);
      }

      // Also verify TS fallback matches WASM path 0-ULP.
      setForceWalkBase5TsFallback(true);
      try {
        for (let i = 0; i < 8; i++) {
          const absS = centerS - 400 + i * 95;
          const u = ((i % 5) - 2) * 140;
          expect(probeStandableInSet(ctx, carveSet, absS, u)).toEqual(
            probeStandableAbs(ctx, absS, u),
          );
        }
      } finally {
        setForceWalkBase5TsFallback(false);
      }
    }
  });

  it('keeps featuresNear bit-exact across disk-gather misses, seam wraps, and fullRingWalk bounds', () => {
    const smallCtx = ringContext(ringSpecFromName('walk-fn-small', presets.small).spec);
    const greatCtx = ringContext(ringSpecFromName('walk-fn-great', presets.great).spec);
    const queries = [
      { ctx: smallCtx, pos: { ts0: 0, s: 8, u: 0, h: 10 }, r: 1200 },
      { ctx: smallCtx, pos: { ts0: smallCtx.tilesAround0 - 1, s: 48, u: -150, h: 10 }, r: 1000 },
      { ctx: greatCtx, pos: { ts0: 25_000, s: 25, u: 180, h: 10 }, r: 900 },
    ];

    expect(probeStandableInSet(smallCtx, null, 8_000, 0)).toEqual(
      probeStandableAbs(smallCtx, 8_000, 0),
    );

    for (const q of queries) {
      const wasmOut = featuresNear(q.ctx, q.pos, q.r);
      const freshCtx = ringContext(q.ctx.spec);
      setForceWalkBase5TsFallback(true);
      try {
        const tsOut = featuresNear(freshCtx, q.pos, q.r);
        expect(wasmOut).toEqual(tsOut);
      } finally {
        setForceWalkBase5TsFallback(false);
      }
    }
  });
});

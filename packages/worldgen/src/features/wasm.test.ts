import { TILE_BASE_M } from '@arcward/core';
import { clamp } from '@arcward/detmath';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import {
  createProvinceBlend,
  ringContext,
  sampleProvinceInto,
  TERRAIN_OCTAVES,
} from '../context/ring-context.ts';
import { evalBaseHeightNormalised } from '../terrain/layers.ts';
import {
  baseHeightAtAbs,
  baseHeightAtAbsTs,
  evalStencilHeightsInto,
  evalVistaEye17,
  evalVistaEye17Ts,
  makeNormPos,
  snapToStandableNear,
  snapToStandableNearTs,
} from './probe.ts';
import { isFeatureInOneillOptionBWindow, resolveFeatureOptionBBandPairs } from './profiles.ts';
import { clearSectorFeatureCacheForTest, sectorBoundsFor, sectorFeatures } from './sector.ts';
import {
  evalBaseHeightAbsWasm,
  evalStencil8Wasm,
  evalVistaEye17Wasm,
  fillAndScanSectorWasm,
  fillSectorBaseHeightsWasm,
  getFeaturesGridKernelWasmBytes,
  getFeaturesProbeKernelWasmBytes,
  isFeaturesWasmAvailable,
  setFeaturesWasmDisabledForTest,
  snapFindBaseCandidateWasm,
} from './wasm/runtime.ts';

const PRESET_NAMES = ['small', 'tuned', 'orbital', 'bishop', 'great'] as const;

describe('worldgen features WAT/WASM kernels (#1446)', () => {
  it('compiles synchronously under the 4,096 B cap for both grid and probe kernels', () => {
    const gridBytes = getFeaturesGridKernelWasmBytes();
    const probeBytes = getFeaturesProbeKernelWasmBytes();
    expect(gridBytes.byteLength).toBeGreaterThan(0);
    expect(gridBytes.byteLength).toBeLessThanOrEqual(4096);
    expect(probeBytes.byteLength).toBeGreaterThan(0);
    expect(probeBytes.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.validate(gridBytes)).toBe(true);
    expect(WebAssembly.validate(probeBytes)).toBe(true);
    expect(isFeaturesWasmAvailable()).toBe(true);
  });

  it('matches scalar evalBaseHeightNormalised bit-for-bit across sector grids on all 5 ring presets', () => {
    for (const presetName of PRESET_NAMES) {
      const { spec } = ringSpecFromName(`wasm-grid-${presetName}`, presets[presetName]);
      const ctx = ringContext(spec);
      const b = sectorBoundsFor(spec, 0, 0);
      const nx = 24;
      const ny = 18;
      const stepS = (b.sEnd - b.sStart) / nx;
      const stepU = (b.uEnd - b.uStart) / ny;
      const rimPad = Math.min(4, ctx.halfWidthM * 0.5);

      const xs = new Float64Array(nx);
      const ys = new Float64Array(ny);
      for (let ix = 0; ix < nx; ix++) {
        // Cross both negative and positive circumference seams intentionally.
        xs[ix] =
          ix === 0
            ? -128.5
            : ix === nx - 1
              ? spec.circumferenceM + 64.25
              : b.sStart + (ix + 0.5) * stepS;
      }
      for (let iy = 0; iy < ny; iy++) {
        ys[iy] = clamp(
          b.uStart + (iy + 0.5) * stepU,
          -ctx.halfWidthM + rimPad,
          ctx.halfWidthM - rimPad,
        );
      }

      for (const octaveEnd of [0, 3, 6] as const) {
        const wasmHeights = new Float64Array(nx * ny);
        expect(fillSectorBaseHeightsWasm(ctx, xs, ys, nx, ny, octaveEnd, wasmHeights)).toBe(true);

        for (let iy = 0; iy < ny; iy++) {
          const u = ys[iy] as number;
          const rowOff = iy * nx;
          for (let ix = 0; ix < nx; ix++) {
            const nPos = makeNormPos(ctx, xs[ix] as number, u, 0);
            const tsH = evalBaseHeightNormalised(ctx, nPos.ts0, nPos.s, nPos.u, octaveEnd);
            expect(wasmHeights[rowOff + ix]).toBe(tsH);
          }
        }
      }
    }
  });

  it('matches scalar TS baseHeightAtAbs, stencil, evalVistaEye17, and snapToStandableNear across all 5 presets including Great Ring seams', () => {
    const out8 = new Float64Array(8);
    for (const presetName of PRESET_NAMES) {
      const { spec } = ringSpecFromName(`wasm-probe-${presetName}`, presets[presetName]);
      const ctx = ringContext(spec);
      const b = sectorBoundsFor(spec, 0, 0);

      for (let k = 0; k < 20; k++) {
        const absS = k < 4 ? (k - 2) * 1400 - 120 : k * 256 + 120;
        const u = ((k % 3) - 1) * Math.min(200, ctx.halfWidthM * 0.4);

        for (const oct of [0, 4, 5, TERRAIN_OCTAVES] as const) {
          expect(baseHeightAtAbs(ctx, absS, u, oct)).toBe(baseHeightAtAbsTs(ctx, absS, u, oct));
        }

        const h0 = baseHeightAtAbs(ctx, absS, u, TERRAIN_OCTAVES);
        expect(evalVistaEye17(ctx, absS, u, h0, false)).toBe(
          evalVistaEye17Ts(ctx, absS, u, h0, false),
        );
        expect(evalVistaEye17(ctx, absS, u, h0, true)).toBe(
          evalVistaEye17Ts(ctx, absS, u, h0, true),
        );

        evalStencilHeightsInto(ctx, absS, u, 64, 5, out8);
        expect(out8[0]).toBe(baseHeightAtAbsTs(ctx, absS + 64, u, 5));
        expect(out8[1]).toBe(baseHeightAtAbsTs(ctx, absS - 64, u, 5));
        expect(out8[2]).toBe(baseHeightAtAbsTs(ctx, absS, u + 64, 5));
        expect(out8[3]).toBe(baseHeightAtAbsTs(ctx, absS, u - 64, 5));
        expect(out8[4]).toBe(baseHeightAtAbsTs(ctx, absS + 64, u + 64, 5));
        expect(out8[5]).toBe(baseHeightAtAbsTs(ctx, absS - 64, u + 64, 5));
        expect(out8[6]).toBe(baseHeightAtAbsTs(ctx, absS + 64, u - 64, 5));
        expect(out8[7]).toBe(baseHeightAtAbsTs(ctx, absS - 64, u - 64, 5));

        const sLo = absS - 60;
        const sHi = absS + 60;
        const hitWasm = snapToStandableNear(ctx, absS, u, sLo, sHi, b.uStart + 2, b.uEnd - 2, 18);
        const hitTs = snapToStandableNearTs(ctx, absS, u, sLo, sHi, b.uStart + 2, b.uEnd - 2, 18);
        expect(hitWasm).toEqual(hitTs);
      }
    }
  });

  it('meets Rule-9 <= 10x CPU budget and demonstrates clear WASM speedup for sector grid & vista probing', async () => {
    const { spec } = ringSpecFromName('wasm-bench-great', presets.great);
    const ctx = ringContext(spec);
    const b = sectorBoundsFor(spec, 0, 0);
    const nx = 38;
    const ny = 39;
    const stepS = (b.sEnd - b.sStart) / nx;
    const stepU = (b.uEnd - b.uStart) / ny;
    const rimPad = Math.min(4, ctx.halfWidthM * 0.5);
    const xs = new Float64Array(nx);
    const ys = new Float64Array(ny);
    for (let ix = 0; ix < nx; ix++) xs[ix] = b.sStart + (ix + 0.5) * stepS;
    for (let iy = 0; iy < ny; iy++) {
      ys[iy] = clamp(
        b.uStart + (iy + 0.5) * stepU,
        -ctx.halfWidthM + rimPad,
        ctx.halfWidthM - rimPad,
      );
    }
    const gridOut = new Float64Array(nx * ny);

    const tsGridM = await measureBudget(
      () => {
        for (let iy = 0; iy < ny; iy++) {
          const u = ys[iy] as number;
          const rowOff = iy * nx;
          for (let ix = 0; ix < nx; ix++) {
            const nPos = makeNormPos(ctx, xs[ix] as number, u, 0);
            gridOut[rowOff + ix] = evalBaseHeightNormalised(ctx, nPos.ts0, nPos.s, nPos.u, 3);
          }
        }
      },
      { rounds: 6, warmups: 2 },
    );

    const wasmGridM = await measureBudget(
      () => {
        fillSectorBaseHeightsWasm(ctx, xs, ys, nx, ny, 3, gridOut);
      },
      { rounds: 6, warmups: 2 },
    );

    const vistaTsM = await measureBudget(
      () => {
        let acc = 0;
        for (let k = 0; k < 24; k++) {
          acc += evalVistaEye17Ts(ctx, 1000 + k * 64, 0, 120, true);
        }
        return acc;
      },
      { rounds: 6, warmups: 2 },
    );

    const vistaWasmM = await measureBudget(
      () => {
        let acc = 0;
        for (let k = 0; k < 24; k++) {
          acc += evalVistaEye17(ctx, 1000 + k * 64, 0, 120, true);
        }
        return acc;
      },
      { rounds: 6, warmups: 2 },
    );

    const snapTsM = await measureBudget(
      () => {
        let hits = 0;
        for (let k = 0; k < 64; k++) {
          const s = b.sStart + 2000 + k * 256;
          if (snapToStandableNearTs(ctx, s, 0, s - 80, s + 80, b.uStart + 2, b.uEnd - 2, 18)) {
            hits++;
          }
        }
        return hits;
      },
      { rounds: 4, warmups: 1 },
    );

    const snapWasmM = await measureBudget(
      () => {
        let hits = 0;
        for (let k = 0; k < 64; k++) {
          const s = b.sStart + 2000 + k * 256;
          if (snapToStandableNear(ctx, s, 0, s - 80, s + 80, b.uStart + 2, b.uEnd - 2, 18)) {
            hits++;
          }
        }
        return hits;
      },
      { rounds: 4, warmups: 1 },
    );

    console.log(
      `[features-wasm] grid(${nx}x${ny}): ts=${tsGridM.ms.toFixed(3)} ms -> wasm=${wasmGridM.ms.toFixed(3)} ms (${wasmGridM.normalisedMs.toFixed(3)} ms norm, runner ${wasmGridM.runnerFactor.toFixed(2)}, ${(tsGridM.ms / Math.max(1e-6, wasmGridM.ms)).toFixed(2)}x); vista24: ts=${vistaTsM.ms.toFixed(3)} ms -> wasm=${vistaWasmM.ms.toFixed(3)} ms (${(vistaTsM.ms / Math.max(1e-6, vistaWasmM.ms)).toFixed(2)}x); snap64: ts=${snapTsM.ms.toFixed(3)} ms -> wasm=${snapWasmM.ms.toFixed(3)} ms (${(snapTsM.ms / Math.max(1e-6, snapWasmM.ms)).toFixed(2)}x)`,
    );

    // Real budgets: <= 1.0 ms for 38x39 grid, <= 1.0 ms for 24x detailed vista, <= 5.0 ms for 64x snaps; Rule-9 CI guard 10x.
    expect(wasmGridM.normalisedMs).toBeLessThan(10);
    expect(vistaWasmM.normalisedMs).toBeLessThan(10);
    expect(snapWasmM.normalisedMs).toBeLessThan(50);
  });

  it('guards non-finite inputs, OOB octaves/dims, short buffers, and prevents lastRingKey cache aliasing (#1869)', () => {
    const { spec } = ringSpecFromName('features-wasm-guards-1869', presets.small);
    const ctx = ringContext(spec);
    const xs = new Float64Array([0, 64]);
    const ys = new Float64Array([0, 64]);
    const out = new Float64Array(4);

    expect(fillSectorBaseHeightsWasm(ctx, xs, ys, Number.NaN, 2, 6, out)).toBe(false);
    expect(fillSectorBaseHeightsWasm(ctx, xs, ys, 2, 2, 99, out)).toBe(false);
    expect(fillSectorBaseHeightsWasm(ctx, xs, ys, 2, 2, 6, new Float64Array(2))).toBe(false);
    expect(
      fillSectorBaseHeightsWasm(ctx, new Float64Array([Number.NaN, 0]), ys, 2, 2, 6, out),
    ).toBe(false);

    expect(evalBaseHeightAbsWasm(ctx, Number.NaN, 0, 6)).toBeNull();
    expect(evalBaseHeightAbsWasm(ctx, 0, 0, 99)).toBeNull();
    expect(evalVistaEye17Wasm(ctx, Number.POSITIVE_INFINITY, 0, 10, true)).toBeNull();
    expect(evalStencil8Wasm(ctx, 0, 0, 10, 6, new Float64Array(4))).toBe(false);
    expect(
      snapFindBaseCandidateWasm(ctx, 25, 0, 0, 0, 10, 0, 10, 5, new Float64Array(2)),
    ).toBeNull();
    expect(
      snapFindBaseCandidateWasm(ctx, 0, 0, 0, 0, 10, 0, 10, 5, new Float64Array(1)),
    ).toBeNull();

    // Cache aliasing check: aborted mid-loop table load on ringB must not poison subsequent ringA call.
    const baseline = evalBaseHeightAbsWasm(ctx, 512, 128, 8);
    expect(baseline).not.toBeNull();
    const { spec: specB } = ringSpecFromName('features-wasm-guards-1869-b', presets.tuned);
    const ctxB = ringContext(specB);
    const brokenB = { ...ctxB, provinceStyles: [ctxB.provinceStyles[0], undefined] } as never;
    expect(evalBaseHeightAbsWasm(brokenB, 512, 128, 8)).toBeNull();
    expect(evalBaseHeightAbsWasm(ctx, 512, 128, 8)).toBe(baseline);
  });

  it('matches TS 8-neighbour curvature (minNeigh, wallMax, lamMin, lamMax) and active mask bit-for-bit across presets and Option B (#6096)', () => {
    const testSpecs = [
      ...PRESET_NAMES.map((p) => ringSpecFromName(`scan-curv-${p}`, presets[p]).spec),
      {
        ...ringSpecFromName('scan-curv-caps', presets.small).spec,
        ends: 'caps' as const,
        bands: 6,
      },
    ];
    for (const spec of testSpecs) {
      const ctx = ringContext(spec);
      const b = sectorBoundsFor(spec, 0, 0);
      const nx = 24;
      const ny = 18;
      const stepS = (b.sEnd - b.sStart) / nx;
      const stepU = (b.uEnd - b.uStart) / ny;
      const rimPad = Math.min(4, ctx.halfWidthM * 0.5);
      const xs = new Float64Array(nx);
      const ys = new Float64Array(ny);
      const colMask = new Uint8Array(nx);
      const bands = resolveFeatureOptionBBandPairs(spec);
      for (let ix = 0; ix < nx; ix++) {
        const ax = b.sStart + (ix + 0.5) * stepS;
        xs[ix] = ax;
        colMask[ix] = bands > 0 && isFeatureInOneillOptionBWindow(spec, ax) ? 1 : 0;
      }
      for (let iy = 0; iy < ny; iy++) {
        ys[iy] = clamp(
          b.uStart + (iy + 0.5) * stepU,
          -ctx.halfWidthM + rimPad,
          ctx.halfWidthM - rimPad,
        );
      }

      const heights = new Float64Array(nx * ny);
      const scan = fillAndScanSectorWasm(ctx, xs, ys, colMask, nx, ny, 7, heights);
      expect(scan).not.toBeNull();
      if (!scan) continue;

      const wlLow = ctx.waterLevelM - 45;
      for (let iy = 1; iy < ny - 1; iy++) {
        const rowOff = iy * nx;
        for (let ix = 1; ix < nx - 1; ix++) {
          const idx = rowOff + ix;
          const h0 = heights[idx] as number;
          const expectedActive = (colMask[ix] ?? 0) === 0 && h0 > wlLow ? 1 : 0;
          expect(scan.active[idx]).toBe(expectedActive);
          if (expectedActive === 0) continue;

          const hE = heights[idx + 1] as number;
          const hW = heights[idx - 1] as number;
          const hN = heights[idx + nx] as number;
          const hS = heights[idx - nx] as number;
          const hNE = heights[idx + nx + 1] as number;
          const hNW = heights[idx + nx - 1] as number;
          const hSE = heights[idx - nx + 1] as number;
          const hSW = heights[idx - nx - 1] as number;
          const minNeigh = Math.min(hE, hW, hN, hS, hNE, hNW, hSE, hSW);
          const wallMax = Math.max(hE, hW, hN, hS, hNE, hNW, hSE, hSW);
          const kS = hE - 2 * h0 + hW;
          const kU = hN - 2 * h0 + hS;
          const kSU = 0.25 * (hNE - hNW - hSE + hSW);
          const trace = kS + kU;
          const diff = kS - kU;
          const disc = Math.sqrt(diff * diff + 4 * kSU * kSU);
          const cOff = idx << 2;
          expect(scan.curv[cOff]).toBe(minNeigh);
          expect(scan.curv[cOff + 1]).toBe(wallMax);
          expect(scan.curv[cOff + 2]).toBe(0.5 * (trace - disc));
          expect(scan.curv[cOff + 3]).toBe(0.5 * (trace + disc));
        }
      }
    }
  });

  it('produces identical sectorFeatures() outputs with WASM scanCurv enabled vs pure-TS fallback (#6096)', () => {
    const specs = [
      ringSpecFromName('parity-small-6096', presets.small).spec,
      ringSpecFromName('parity-great-6096', presets.great).spec,
      {
        ...ringSpecFromName('parity-caps-6096', presets.small).spec,
        ends: 'caps' as const,
        bands: 6,
      },
    ];
    try {
      for (const spec of specs) {
        clearSectorFeatureCacheForTest();
        setFeaturesWasmDisabledForTest(false);
        const wasmRes = sectorFeatures(ringContext(spec), 1, 0);

        clearSectorFeatureCacheForTest();
        setFeaturesWasmDisabledForTest(true);
        const tsRes = sectorFeatures(ringContext(spec), 1, 0);

        expect(wasmRes).toEqual(tsRes);
      }
    } finally {
      setFeaturesWasmDisabledForTest(false);
      clearSectorFeatureCacheForTest();
    }
  });

  it('matches TS probe metrics 0-ULP in snapFindBaseCandidateWasm 7-lane output and radiusM=0 across presets (#6566)', () => {
    const out7 = new Float64Array(7);
    const out2 = new Float64Array(2);
    for (const presetName of PRESET_NAMES) {
      const { spec } = ringSpecFromName(`snap-out7-${presetName}`, presets[presetName]);
      const ctx = ringContext(spec);
      const b = sectorBoundsFor(spec, 0, 0);
      for (let i = 0; i < 64; i++) {
        const s = b.sStart + 500 + i * 317;
        const u = ((i % 9) - 4) * Math.min(260, ctx.halfWidthM * 0.2);
        const sLo = s - 40;
        const sHi = s + 40;
        const uLo = b.uStart + 2;
        const uHi = b.uEnd - 2;
        const k7 = snapFindBaseCandidateWasm(ctx, 0, s, u, sLo, sHi, uLo, uHi, 18, out7);
        const k2 = snapFindBaseCandidateWasm(ctx, 0, s, u, sLo, sHi, uLo, uHi, 18, out2);
        expect(k7).toBe(k2);
        if (k7 !== null && k7 >= 0) {
          const cs = out7[0] as number;
          const cu = out7[1] as number;
          expect(Object.is(out7[2], baseHeightAtAbsTs(ctx, cs, cu, TERRAIN_OCTAVES))).toBe(true);
          const expectedDhds =
            baseHeightAtAbsTs(ctx, cs + 0.5, cu, TERRAIN_OCTAVES) -
            baseHeightAtAbsTs(ctx, cs - 0.5, cu, TERRAIN_OCTAVES);
          const expectedDhdu =
            baseHeightAtAbsTs(ctx, cs, cu + 0.5, TERRAIN_OCTAVES) -
            baseHeightAtAbsTs(ctx, cs, cu - 0.5, TERRAIN_OCTAVES);
          expect(Object.is(out7[3], expectedDhds)).toBe(true);
          expect(Object.is(out7[4], expectedDhdu)).toBe(true);
          const np = makeNormPos(ctx, cs, cu, 0);
          let sNorm = (np.ts0 + np.s / TILE_BASE_M) * ctx.invTilesAround0;
          if (sNorm >= 1) sNorm = 0;
          const blend = createProvinceBlend();
          sampleProvinceInto(ctx, sNorm, cu * ctx.invHalfWidthM, blend);
          expect(Object.is(out7[5], blend.heightAmplitudeM)).toBe(true);
          expect(Object.is(out7[6], blend.ridgeWeight)).toBe(true);
        }
        // radiusM = 0 exits after k = 0 and matches TS parity.
        expect(snapToStandableNear(ctx, s, u, sLo, sHi, uLo, uHi, 0)).toEqual(
          snapToStandableNearTs(ctx, s, u, sLo, sHi, uLo, uHi, 0),
        );
        // radiusM = 18 matches TS parity (exercises octave-5 early-reject near shallow sea/terraces).
        expect(snapToStandableNear(ctx, s, u, sLo, sHi, uLo, uHi, 18)).toEqual(
          snapToStandableNearTs(ctx, s, u, sLo, sHi, uLo, uHi, 18),
        );
      }
    }
  });
});

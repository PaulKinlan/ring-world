// Pluggable Turquoise Cenote Karst world generator (`'limestone-cenotes-v1'`, #2219).
// Sunlit Yucatán limestone plateau punctuated by deep circular/oval turquoise water-filled
// sinkhole cenotes (-6..-16 m) with scalloped rim benches and lush emerald jungle basins.
// Pure deterministic math via @arcward/detmath + @arcward/noise (zero Math.sin/cos/exp/pow).
// Strictly even integer periodicities guarantee exact s = 0 / C wrap continuity.
import {
  type CapsuleHit,
  type CoarseSample,
  deltaPosS,
  floorMod,
  type Ground,
  type MaterialId,
  normalisePos,
  type OverviewData,
  type RingPos,
  TILE_BASE_M,
  TILE_HEIGHT_SAMPLES,
  TILE_MATERIAL_SAMPLES,
  type TileData,
  type TileKey,
} from '@arcward/core';
import { clamp, dcos, dhypot, dsin, smoothstep } from '@arcward/detmath';
import { fbm2, ridged2 } from '@arcward/noise';
import {
  LOCAL_CELL0_M,
  type RingContext,
  SEA_LEVEL_M,
  TERRAIN_OCTAVES,
} from '../context/ring-context.ts';
import { overviewTexelCoords } from '../overview/overview.ts';
import { assertTileLevel, octavesForLevel } from '../terrain/layers.ts';
import { evalLimestoneCenotesTileWasm } from './limestone-cenotes-wasm/runtime.ts';
import type { WorldGenerator } from './types.ts';

const TWO_PI = 2 * Math.PI;
const INV_TILE_BASE = 1 / TILE_BASE_M;
const INV_LOCAL_CELL0 = 1 / LOCAL_CELL0_M;
const CAPSULE_NORMAL_EPS_M = 0.25;
const CAPSULE_MAX_SWEEP_STEPS = 512;

interface CenoteEval {
  readonly heightM: number;
  readonly cenoteMask: number;
  readonly rimBenchMask: number;
  readonly karstRidgeMask: number;
  readonly amp: number;
}

function cenoteAmplitudeM(ctx: RingContext): number {
  const r = Number.isFinite(ctx.spec.radiusM) && ctx.spec.radiusM > 0 ? ctx.spec.radiusM : 3_259.5;
  if (ctx.spec.ends === 'caps') {
    return clamp(r * 0.026, 45, 165);
  }
  return clamp(r * 0.00038, 240, 480);
}

function cenoteCellPeriodS(ctx: RingContext): number {
  // Strictly even integer broad cenote sinkhole & limestone dome wavelength (~2,000 m open / ~1,050 m caps)
  // keeping coarse CDLOD L3 slopes < 2.0 and L0 slopes < 2.2 with scalloped limestone rims.
  const targetM = ctx.spec.ends === 'caps' ? 1_050 : 2_000;
  return Math.max(10, Math.round(ctx.spec.circumferenceM / (targetM * 2)) * 2);
}

function beltPeriodS(ctx: RingContext): number {
  // Strictly even integer so both primary and half-harmonic cenote aquifer belts wrap at s = 0 / C.
  return Math.max(4, Math.min(20, Math.round(ctx.builderPeriodS * 0.4) * 2));
}

function evalCenoteSample(
  ctx: RingContext,
  sWrapM: number,
  sNorm: number,
  uM: number,
  uNorm: number,
  octaves: number,
): CenoteEval {
  const amp = cenoteAmplitudeM(ctx);
  const cenotePeriod = cenoteCellPeriodS(ctx);
  const beltCount = beltPeriodS(ctx);
  const absU = Math.abs(uNorm);

  // 1. Macro Yucatán limestone shelf & winding subterranean aquifer belt.
  const macroX = sNorm * ctx.builderPeriodS;
  const macroY = uNorm * 2.0;
  const macroFbm = fbm2(ctx.builderSeed, macroX, macroY, ctx.builderOctaves);

  const beltPhase = sNorm * TWO_PI * beltCount + ctx.builderBandPhase;
  const beltCenterU = 0.28 * dsin(beltPhase) + 0.14 * dcos(beltPhase * 0.5) + macroFbm * 0.18;
  const beltDist = Math.abs(uNorm - beltCenterU);
  const aquiferMask = (1 - smoothstep(0.18, 0.58, beltDist)) * (1 - smoothstep(0.72, 0.94, absU));

  // 2. Circular/oval cenote sinkholes, scalloped limestone rim benches & emerald karst hills.
  const safeOct = Math.max(0, Math.min(4, Math.floor(octaves)));
  let detailH = 0;
  let pitField = 0.45;
  let ridgeField = 0.35;
  if (safeOct > 0) {
    const lx = sWrapM * INV_LOCAL_CELL0;
    const ly = uM * INV_LOCAL_CELL0;
    const localOct = {
      octaves: safeOct,
      lacunarity: ctx.localOctaves.lacunarity,
      gain: ctx.localOctaves.gain,
      firstPeriodX: ctx.localOctaves.firstPeriodX,
      firstPeriodY: 0,
    };
    detailH = fbm2(ctx.fbmSeed, lx, ly, localOct) * amp * 0.012;

    const cenoteOct = {
      octaves: 1,
      lacunarity: 2 as const,
      gain: 0.5,
      firstPeriodX: cenotePeriod,
      firstPeriodY: 0,
    };
    const cx = sNorm * cenotePeriod;
    const cy = uM * (cenotePeriod / ctx.spec.circumferenceM);
    const broadFbm = fbm2((ctx.builderSeed + 353) >>> 0, cx, cy, cenoteOct) * 0.5 + 0.5;
    ridgeField = ridged2(ctx.ridgedSeed, cx, cy, cenoteOct);
    pitField = broadFbm;
  }

  // Smooth oval cenote basins where broadFbm dips low along the aquifer belt, surrounded by
  // a scalloped pale limestone rim bench ring (`0.40..0.66`).
  const cenoteCore = (1 - smoothstep(0.24, 0.48, pitField)) * (0.45 + 0.55 * aquiferMask);
  const rimRing =
    smoothstep(0.4, 0.52, pitField) * (1 - smoothstep(0.52, 0.66, pitField)) * aquiferMask;
  const karstRidgeMask = smoothstep(0.58, 0.9, ridgeField) * (1 - cenoteCore);

  const plateauH =
    (0.08 + 0.06 * (macroFbm * 0.5 + 0.5) + 0.14 * smoothstep(0.68, 0.98, absU)) * amp +
    karstRidgeMask * amp * 0.28 +
    rimRing * amp * 0.045 +
    detailH;
  const cenoteBedH = -clamp(amp * 0.032, 6.0, 16.0) - 2.5 * cenoteCore;

  const heightM = plateauH * (1 - cenoteCore) + cenoteBedH * cenoteCore;

  return {
    heightM,
    cenoteMask: cenoteCore,
    rimBenchMask: rimRing,
    karstRidgeMask,
    amp,
  };
}

function classifyCenoteMaterial(
  ctx: RingContext,
  heightM: number,
  cenoteMask: number,
  rimBenchMask: number,
  karstRidgeMask: number,
): MaterialId {
  const ids = ctx.materialIds;
  if (heightM <= SEA_LEVEL_M) return ids.water;
  if (cenoteMask > 0.2 && heightM < 5.0) return ids.sand;
  if (rimBenchMask > 0.22 || karstRidgeMask > 0.35) return ids.rock;
  return ids.grass;
}

function cenoteHeightAt(
  ctx: RingContext,
  ts0: number,
  s: number,
  u: number,
  octaves: number = TERRAIN_OCTAVES,
): number {
  const safeTs0 = Number.isFinite(ts0) ? ts0 : 0;
  const safeS = Number.isFinite(s) ? s : 0;
  const safeU = Number.isFinite(u) ? u : 0;
  const c = ctx.spec.circumferenceM;
  const sWrapM = floorMod(safeTs0 * TILE_BASE_M + safeS, c);
  const sNorm = sWrapM / c;
  const uNorm = clamp(safeU * ctx.invHalfWidthM, -1, 1);
  return evalCenoteSample(ctx, sWrapM, sNorm, safeU, uNorm, octaves).heightM;
}

function cenoteMaterialAt(
  ctx: RingContext,
  ts0: number,
  s: number,
  u: number,
  heightM?: number,
): MaterialId {
  const safeTs0 = Number.isFinite(ts0) ? ts0 : 0;
  const safeS = Number.isFinite(s) ? s : 0;
  const safeU = Number.isFinite(u) ? u : 0;
  const c = ctx.spec.circumferenceM;
  const sWrapM = floorMod(safeTs0 * TILE_BASE_M + safeS, c);
  const sNorm = sWrapM / c;
  const uNorm = clamp(safeU * ctx.invHalfWidthM, -1, 1);
  const sample = evalCenoteSample(ctx, sWrapM, sNorm, safeU, uNorm, TERRAIN_OCTAVES);
  const h = heightM !== undefined && Number.isFinite(heightM) ? heightM : sample.heightM;
  return classifyCenoteMaterial(
    ctx,
    h,
    sample.cenoteMask,
    sample.rimBenchMask,
    sample.karstRidgeMask,
  );
}

function cenoteSampleCoarse(ctx: RingContext, sNorm: number, uNorm: number): CoarseSample {
  const safeS = Number.isFinite(sNorm) ? floorMod(sNorm, 1) : 0;
  const safeU = Number.isFinite(uNorm) ? clamp(uNorm, -1, 1) : 0;
  const sWrapM = safeS * ctx.spec.circumferenceM;
  const uM = safeU * ctx.halfWidthM;
  const sample = evalCenoteSample(ctx, sWrapM, safeS, uM, safeU, 3);
  const material = classifyCenoteMaterial(
    ctx,
    sample.heightM,
    sample.cenoteMask,
    sample.rimBenchMask,
    sample.karstRidgeMask,
  );
  const water = sample.heightM <= SEA_LEVEL_M;
  const albedo: readonly [number, number, number] = water
    ? [0.08, 0.56, 0.64]
    : material === ctx.materialIds.sand
      ? [0.85, 0.82, 0.72]
      : material === ctx.materialIds.rock
        ? [0.76, 0.74, 0.66]
        : [0.16, 0.44, 0.22];
  return { heightM: sample.heightM, albedo, water, material };
}

const colMacroX = new Float64Array(TILE_HEIGHT_SAMPLES);
const colLx = new Float64Array(TILE_HEIGHT_SAMPLES);
const colCx = new Float64Array(TILE_HEIGHT_SAMPLES);
const colBeltWave = new Float64Array(TILE_HEIGHT_SAMPLES);

function cenoteGenerateTile(ctx: RingContext, key: TileKey): TileData {
  const { level, ts, tu } = key;
  assertTileLevel(level);
  if (!Number.isSafeInteger(ts) || !Number.isSafeInteger(tu)) {
    throw new RangeError(
      `limestone-cenotes-v1: tile coordinates (${ts}, ${tu}) must be safe integers`,
    );
  }
  const step = 1 << level;
  const octaves = octavesForLevel(level);
  const safeOct = Math.max(0, Math.min(4, Math.floor(octaves)));
  const wrappedTs = ctx.tilesAround0 % step === 0 ? floorMod(ts, ctx.tilesAround0 / step) : ts;
  const baseSM = wrappedTs * step * TILE_BASE_M;
  const baseUM = tu * step * TILE_BASE_M;

  const c = ctx.spec.circumferenceM;
  const invC = 1 / c;
  const amp = cenoteAmplitudeM(ctx);
  const cenotePeriod = cenoteCellPeriodS(ctx);
  const cenoteScaleU = cenotePeriod * invC;
  const beltCount = beltPeriodS(ctx);
  const baseCenoteBedH = -clamp(amp * 0.032, 6.0, 16.0);

  const wasmTile = evalLimestoneCenotesTileWasm(
    ctx,
    step,
    wrappedTs,
    tu,
    safeOct,
    amp,
    cenotePeriod,
    beltCount,
    baseCenoteBedH,
  );
  if (wasmTile !== null) {
    return {
      key,
      ringKey: ctx.ringKey,
      heights: wasmTile.heights,
      material: wasmTile.material,
      minH: wasmTile.minH,
      maxH: wasmTile.maxH,
    };
  }

  const cenoteFbmSeed = (ctx.builderSeed + 353) >>> 0;

  const localOct =
    safeOct > 0
      ? {
          octaves: safeOct,
          lacunarity: ctx.localOctaves.lacunarity,
          gain: ctx.localOctaves.gain,
          firstPeriodX: ctx.localOctaves.firstPeriodX,
          firstPeriodY: 0,
        }
      : null;
  const cenoteOct =
    safeOct > 0
      ? {
          octaves: 1,
          lacunarity: 2 as const,
          gain: 0.5,
          firstPeriodX: cenotePeriod,
          firstPeriodY: 0,
        }
      : null;

  for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
    const sWrapM = floorMod(baseSM + (col - 1) * step, c);
    const sNorm = sWrapM * invC;
    const beltPhase = sNorm * TWO_PI * beltCount + ctx.builderBandPhase;
    colMacroX[col] = sNorm * ctx.builderPeriodS;
    colLx[col] = sWrapM * INV_LOCAL_CELL0;
    colCx[col] = sNorm * cenotePeriod;
    colBeltWave[col] = 0.28 * dsin(beltPhase) + 0.14 * dcos(beltPhase * 0.5);
  }

  const heights = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
  const material = new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES);
  let minH = Number.POSITIVE_INFINITY;
  let maxH = Number.NEGATIVE_INFINITY;

  for (let row = 0; row < TILE_HEIGHT_SAMPLES; row++) {
    const uM = baseUM + (row - 1) * step;
    const uNorm = clamp(uM * ctx.invHalfWidthM, -1, 1);
    const absU = Math.abs(uNorm);
    const macroY = uNorm * 2.0;
    const ly = uM * INV_LOCAL_CELL0;
    const cy = uM * cenoteScaleU;
    const rowRimLift = 0.14 * smoothstep(0.68, 0.98, absU);
    const rowAquiferEdge = 1 - smoothstep(0.72, 0.94, absU);

    const hRowOff = row * TILE_HEIGHT_SAMPLES;
    const mRow = row - 1;
    const mRowOff = mRow * TILE_MATERIAL_SAMPLES;

    for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
      const macroFbm = fbm2(ctx.builderSeed, colMacroX[col] as number, macroY, ctx.builderOctaves);
      const beltCenterU = (colBeltWave[col] as number) + macroFbm * 0.18;
      const beltDist = Math.abs(uNorm - beltCenterU);
      const aquiferMask = (1 - smoothstep(0.18, 0.58, beltDist)) * rowAquiferEdge;

      let detailH = 0;
      let pitField = 0.45;
      let ridgeField = 0.35;
      if (localOct && cenoteOct) {
        detailH = fbm2(ctx.fbmSeed, colLx[col] as number, ly, localOct) * amp * 0.012;
        const cx = colCx[col] as number;
        pitField = fbm2(cenoteFbmSeed, cx, cy, cenoteOct) * 0.5 + 0.5;
        ridgeField = ridged2(ctx.ridgedSeed, cx, cy, cenoteOct);
      }

      const cenoteCore = (1 - smoothstep(0.24, 0.48, pitField)) * (0.45 + 0.55 * aquiferMask);
      const rimRing =
        smoothstep(0.4, 0.52, pitField) * (1 - smoothstep(0.52, 0.66, pitField)) * aquiferMask;
      const karstRidgeMask = smoothstep(0.58, 0.9, ridgeField) * (1 - cenoteCore);

      const plateauH =
        (0.08 + 0.06 * (macroFbm * 0.5 + 0.5) + rowRimLift) * amp +
        karstRidgeMask * amp * 0.28 +
        rimRing * amp * 0.045 +
        detailH;
      const cenoteBedH = baseCenoteBedH - 2.5 * cenoteCore;

      const h = plateauH * (1 - cenoteCore) + cenoteBedH * cenoteCore;

      heights[hRowOff + col] = h;
      if (h < minH) minH = h;
      if (h > maxH) maxH = h;
      const mCol = col - 1;
      if (mRow >= 0 && mRow < TILE_MATERIAL_SAMPLES && mCol >= 0 && mCol < TILE_MATERIAL_SAMPLES) {
        material[mRowOff + mCol] = classifyCenoteMaterial(
          ctx,
          h,
          cenoteCore,
          rimRing,
          karstRidgeMask,
        );
      }
    }
  }

  return {
    key,
    ringKey: ctx.ringKey,
    heights,
    material,
    minH,
    maxH,
  };
}

function cenoteGenerateOverview(
  ctx: RingContext,
  width: number,
  height: number,
  rows?: readonly [number, number],
): OverviewData {
  const w = Math.max(1, Math.floor(width));
  const h = Math.max(1, Math.floor(height));
  const rowStart = rows ? Math.max(0, Math.min(h, Math.floor(rows[0]))) : 0;
  const rowEnd = rows ? Math.max(rowStart, Math.min(h, Math.floor(rows[1]))) : h;
  const rowCount = rowEnd - rowStart;

  const albedo = new Uint8Array(w * rowCount * 4);
  const heights = new Float32Array(w * rowCount);
  for (let ry = 0; ry < rowCount; ry++) {
    const y = rowStart + ry;
    const rowOff = ry * w;
    for (let x = 0; x < w; x++) {
      const { sNorm, uNorm } = overviewTexelCoords(x, y, w, h);
      const sample = cenoteSampleCoarse(ctx, sNorm, uNorm);
      const idx = rowOff + x;
      heights[idx] = sample.heightM;
      const px = idx * 4;
      albedo[px] = Math.round(clamp(sample.albedo[0], 0, 1) * 255);
      albedo[px + 1] = Math.round(clamp(sample.albedo[1], 0, 1) * 255);
      albedo[px + 2] = Math.round(clamp(sample.albedo[2], 0, 1) * 255);
      albedo[px + 3] = sample.water ? 255 : 0;
    }
  }
  return {
    ringKey: ctx.ringKey,
    width: w,
    height: h,
    rows: [rowStart, rowEnd],
    albedo,
    heights,
  };
}

function cenoteGroundFor(ctx: RingContext): Ground {
  const C = ctx.spec.circumferenceM;
  const halfW = ctx.halfWidthM;
  const evalAtAbs = (sAbsM: number, uM: number): number => {
    const sWrapM = floorMod(sAbsM, C);
    return evalCenoteSample(
      ctx,
      sWrapM,
      sWrapM / C,
      uM,
      clamp(uM * ctx.invHalfWidthM, -1, 1),
      TERRAIN_OCTAVES,
    ).heightM;
  };
  const sampleAt = (ts0: number, s: number, u: number): number =>
    cenoteHeightAt(ctx, ts0, s, clamp(u, -halfW, halfW), TERRAIN_OCTAVES);

  const normalAt = (sAbsM: number, uM: number): readonly [number, number, number] => {
    const e = CAPSULE_NORMAL_EPS_M;
    const dhds = (evalAtAbs(sAbsM + e, uM) - evalAtAbs(sAbsM - e, uM)) / (2 * e);
    const dhdu = (evalAtAbs(sAbsM, uM + e) - evalAtAbs(sAbsM, uM - e)) / (2 * e);
    const inv = 1 / dhypot(dhypot(dhds, dhdu), 1);
    return [-dhds * inv, -dhdu * inv, inv];
  };

  return {
    heightAt: sampleAt,
    sweepCapsule(from: RingPos, to: RingPos): CapsuleHit {
      const ds = deltaPosS(from, to, C);
      const du = to.u - from.u;
      const dh = to.h - from.h;
      const dist = dhypot(dhypot(ds, du), dh);
      const steps = Math.max(1, Math.min(CAPSULE_MAX_SWEEP_STEPS, Math.ceil(dist * 4)));
      const fromAbsS = from.ts0 * TILE_BASE_M + from.s;
      for (let i = 1; i <= steps; i++) {
        const t = i / steps;
        const curAbsS = fromAbsS + ds * t;
        const curU = clamp(from.u + du * t, -halfW, halfW);
        const curH = from.h + dh * t;
        const gH = evalAtAbs(curAbsS, curU);
        if (curH <= gH) {
          const hitPos = normalisePos(
            {
              ts0: Math.floor(curAbsS * INV_TILE_BASE),
              s: curAbsS - Math.floor(curAbsS * INV_TILE_BASE) * TILE_BASE_M,
              u: curU,
              h: gH,
            },
            C,
          );
          return { pos: hitPos, hitNormal: normalAt(curAbsS, curU) };
        }
      }
      return {
        pos: normalisePos({ ts0: to.ts0, s: to.s, u: clamp(to.u, -halfW, halfW), h: to.h }, C),
      };
    },
  };
}

/** Built-in Turquoise Cenote Karst pluggable world generator (`'limestone-cenotes-v1'`, #2219). */
export const limestoneCenotesV1Generator: WorldGenerator = Object.freeze({
  id: 'limestone-cenotes-v1',
  label: 'Turquoise Cenote Karst',
  summary:
    'Sunlit Yucatán limestone plateau punctuated by deep circular turquoise water-filled sinkhole cenotes with scalloped rim benches and emerald jungle basins.',
  supportsEnds: Object.freeze(['rim', 'caps'] as const),
  heightAt: cenoteHeightAt,
  materialAt: cenoteMaterialAt,
  sampleCoarse: cenoteSampleCoarse,
  generateTile: cenoteGenerateTile,
  generateOverview: cenoteGenerateOverview,
  groundFor: cenoteGroundFor,
});

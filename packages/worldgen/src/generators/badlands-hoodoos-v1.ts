// Pluggable Painted Badlands & Hoodoos world generator (`'badlands-hoodoos-v1'`, #2219).
// Bryce-Canyon stratified terracotta/ochre/sienna sandstone benches, eroded fluted hoodoo pillars,
// incised dry arroyos, occasional desert tinaja pools, and sweeping red-rock flats.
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
import { evalBadlandsHoodoosTileWasm } from './badlands-hoodoos-wasm/runtime.ts';
import type { WorldGenerator } from './types.ts';

const TWO_PI = 2 * Math.PI;
const INV_TILE_BASE = 1 / TILE_BASE_M;
const INV_LOCAL_CELL0 = 1 / LOCAL_CELL0_M;
const CAPSULE_NORMAL_EPS_M = 0.25;
const CAPSULE_MAX_SWEEP_STEPS = 512;

interface BadlandsEval {
  readonly heightM: number;
  readonly benchMask: number;
  readonly hoodooMask: number;
  readonly arroyoMask: number;
  readonly strataFrac: number;
}

function badlandsAmplitudeM(ctx: RingContext): number {
  const r = Number.isFinite(ctx.spec.radiusM) && ctx.spec.radiusM > 0 ? ctx.spec.radiusM : 3_259.5;
  if (ctx.spec.ends === 'caps') {
    return clamp(r * 0.03, 50, 185);
  }
  return clamp(r * 0.00044, 280, 560);
}

function hoodooCellPeriodS(ctx: RingContext): number {
  // Strictly even integer broad amphitheatre & hoodoo cluster wavelength (~2,200 m open / ~1,150 m caps)
  // keeping coarse CDLOD L3 slopes < 2.0 and L0 slopes < 2.2 with sculpted sandstone shoulders.
  const targetM = ctx.spec.ends === 'caps' ? 1_150 : 2_200;
  return Math.max(10, Math.round(ctx.spec.circumferenceM / (targetM * 2)) * 2);
}

function gullyPeriodS(ctx: RingContext): number {
  // Strictly even integer so both primary and half-harmonic incised arroyos wrap seamlessly at s = 0 / C.
  return Math.max(4, Math.min(20, Math.round(ctx.builderPeriodS * 0.45) * 2));
}

function smoothStrataSteps(t01: number): number {
  // Strictly monotonic C1 smooth 4-tier stratified sandstone bench profile (0.018 * 4 * 2pi < 1).
  const t = clamp(t01, 0, 1);
  return clamp(t + 0.018 * dsin(t * 4 * TWO_PI), 0, 1);
}

function evalBadlandsSample(
  ctx: RingContext,
  sWrapM: number,
  sNorm: number,
  uM: number,
  uNorm: number,
  octaves: number,
): BadlandsEval {
  const amp = badlandsAmplitudeM(ctx);
  const hoodooPeriod = hoodooCellPeriodS(ctx);
  const gullyCount = gullyPeriodS(ctx);
  const absU = Math.abs(uNorm);

  // 1. Macro desert basin & painted amphitheatre envelope.
  const macroX = sNorm * ctx.builderPeriodS;
  const macroY = uNorm * 2.1;
  const macroFbm = fbm2(ctx.builderSeed, macroX, macroY, ctx.builderOctaves);

  // 2. Incised dry arroyos carving sinuous red-sand channels between badland fins.
  const gullyPhase = sNorm * TWO_PI * gullyCount + ctx.builderBandPhase;
  const arroyoCenterU = 0.4 * dsin(gullyPhase) + 0.19 * dcos(gullyPhase * 0.5) + macroFbm * 0.22;
  const arroyoDist = Math.abs(uNorm - arroyoCenterU);
  const arroyoMask = 1 - smoothstep(0.03, 0.13, arroyoDist);

  // Rare desert flash-pool tinajas tucked inside shaded arroyo bends.
  const tinajaWave = dsin(gullyPhase * 0.5 + 1.2) * dcos(uNorm * 5.5 + macroFbm * 2.0);
  const tinajaMask =
    arroyoMask * smoothstep(0.36, 0.74, tinajaWave) * (1 - smoothstep(0.64, 0.9, absU));

  // 3. Stratified terracotta benches & fluted hoodoo clusters.
  const safeOct = Math.max(0, Math.min(4, Math.floor(octaves)));
  let screeRippleH = 0;
  let badlandField = 0.36;
  let ridgeField = 0.3;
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
    screeRippleH = fbm2(ctx.fbmSeed, lx, ly, localOct) * amp * 0.014;

    const hoodooOct = {
      octaves: 1,
      lacunarity: 2 as const,
      gain: 0.5,
      firstPeriodX: hoodooPeriod,
      firstPeriodY: 0,
    };
    const hx = sNorm * hoodooPeriod;
    const hy = uM * (hoodooPeriod / ctx.spec.circumferenceM);
    const broadFbm = fbm2((ctx.builderSeed + 233) >>> 0, hx, hy, hoodooOct) * 0.5 + 0.5;
    ridgeField = ridged2(ctx.ridgedSeed, hx, hy, hoodooOct);
    badlandField = broadFbm * 0.55 + ridgeField * 0.45;
  }

  const notInArroyo = 1 - arroyoMask * 0.9;
  const benchRaw = smoothstep(0.22, 0.9, badlandField) * notInArroyo;
  const benchMask = smoothStrataSteps(benchRaw);
  const hoodooMask =
    smoothstep(0.48, 0.94, ridgeField) * smoothstep(0.28, 0.78, badlandField) * notInArroyo;

  const flatFloorH =
    (0.04 + 0.04 * (macroFbm * 0.5 + 0.5) + 0.075 * smoothstep(0.75, 0.98, absU)) * amp +
    screeRippleH;
  const sculptedH = (benchMask * 0.38 + hoodooMask * 0.3) * amp;
  const arroyoFloorH = (0.012 + 0.014 * (macroFbm * 0.5 + 0.5)) * amp + screeRippleH * 0.35;
  const tinajaBedH = -clamp(amp * 0.015, 2.5, 6.0);

  const landH =
    (flatFloorH + sculptedH) * (1 - arroyoMask * 0.68) + arroyoFloorH * (arroyoMask * 0.68);
  const heightM = landH * (1 - tinajaMask) + tinajaBedH * tinajaMask;
  const strataFrac = clamp(heightM / Math.max(1, amp * 0.85), 0, 1);

  return { heightM, benchMask, hoodooMask, arroyoMask, strataFrac };
}

function classifyBadlandsMaterial(
  ctx: RingContext,
  heightM: number,
  benchMask: number,
  hoodooMask: number,
): MaterialId {
  const ids = ctx.materialIds;
  if (heightM <= SEA_LEVEL_M) return ids.water;
  if (hoodooMask > 0.18 || benchMask > 0.22) return ids.rock;
  return ids.sand;
}

function badlandsHeightAt(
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
  return evalBadlandsSample(ctx, sWrapM, sNorm, safeU, uNorm, octaves).heightM;
}

function badlandsMaterialAt(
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
  const sample = evalBadlandsSample(ctx, sWrapM, sNorm, safeU, uNorm, TERRAIN_OCTAVES);
  const h = heightM !== undefined && Number.isFinite(heightM) ? heightM : sample.heightM;
  return classifyBadlandsMaterial(ctx, h, sample.benchMask, sample.hoodooMask);
}

function badlandsSampleCoarse(ctx: RingContext, sNorm: number, uNorm: number): CoarseSample {
  const safeS = Number.isFinite(sNorm) ? floorMod(sNorm, 1) : 0;
  const safeU = Number.isFinite(uNorm) ? clamp(uNorm, -1, 1) : 0;
  const sWrapM = safeS * ctx.spec.circumferenceM;
  const uM = safeU * ctx.halfWidthM;
  const sample = evalBadlandsSample(ctx, sWrapM, safeS, uM, safeU, 3);
  const material = classifyBadlandsMaterial(
    ctx,
    sample.heightM,
    sample.benchMask,
    sample.hoodooMask,
  );
  const water = sample.heightM <= SEA_LEVEL_M;
  const band = dsin(sample.strataFrac * 4 * TWO_PI) * 0.5 + 0.5;
  const albedo: readonly [number, number, number] = water
    ? [0.1, 0.42, 0.38]
    : material === ctx.materialIds.rock
      ? [0.68 + 0.14 * band, 0.34 + 0.18 * band, 0.22 + 0.1 * band]
      : [0.8, 0.58, 0.4];
  return { heightM: sample.heightM, albedo, water, material };
}

const colMacroX = new Float64Array(TILE_HEIGHT_SAMPLES);
const colLx = new Float64Array(TILE_HEIGHT_SAMPLES);
const colHx = new Float64Array(TILE_HEIGHT_SAMPLES);
const colArroyoWave = new Float64Array(TILE_HEIGHT_SAMPLES);
const colTinajaSin = new Float64Array(TILE_HEIGHT_SAMPLES);

function badlandsGenerateTile(ctx: RingContext, key: TileKey): TileData {
  const { level, ts, tu } = key;
  assertTileLevel(level);
  if (!Number.isSafeInteger(ts) || !Number.isSafeInteger(tu)) {
    throw new RangeError(
      `badlands-hoodoos-v1: tile coordinates (${ts}, ${tu}) must be safe integers`,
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
  const amp = badlandsAmplitudeM(ctx);
  const hoodooPeriod = hoodooCellPeriodS(ctx);
  const hoodooScaleU = hoodooPeriod * invC;
  const gullyCount = gullyPeriodS(ctx);
  const tinajaBedH = -clamp(amp * 0.015, 2.5, 6.0);

  const wasmTile = evalBadlandsHoodoosTileWasm(
    ctx,
    step,
    wrappedTs,
    tu,
    safeOct,
    amp,
    hoodooPeriod,
    gullyCount,
    tinajaBedH,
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

  const badlandsFbmSeed = (ctx.builderSeed + 233) >>> 0;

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
  const hoodooOct =
    safeOct > 0
      ? {
          octaves: 1,
          lacunarity: 2 as const,
          gain: 0.5,
          firstPeriodX: hoodooPeriod,
          firstPeriodY: 0,
        }
      : null;

  for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
    const sWrapM = floorMod(baseSM + (col - 1) * step, c);
    const sNorm = sWrapM * invC;
    const gullyPhase = sNorm * TWO_PI * gullyCount + ctx.builderBandPhase;
    colMacroX[col] = sNorm * ctx.builderPeriodS;
    colLx[col] = sWrapM * INV_LOCAL_CELL0;
    colHx[col] = sNorm * hoodooPeriod;
    colArroyoWave[col] = 0.4 * dsin(gullyPhase) + 0.19 * dcos(gullyPhase * 0.5);
    colTinajaSin[col] = dsin(gullyPhase * 0.5 + 1.2);
  }

  const heights = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
  const material = new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES);
  let minH = Number.POSITIVE_INFINITY;
  let maxH = Number.NEGATIVE_INFINITY;

  for (let row = 0; row < TILE_HEIGHT_SAMPLES; row++) {
    const uM = baseUM + (row - 1) * step;
    const uNorm = clamp(uM * ctx.invHalfWidthM, -1, 1);
    const absU = Math.abs(uNorm);
    const macroY = uNorm * 2.1;
    const ly = uM * INV_LOCAL_CELL0;
    const hy = uM * hoodooScaleU;
    const rowRimLift = 0.075 * smoothstep(0.75, 0.98, absU);
    const rowTinajaEdge = 1 - smoothstep(0.64, 0.9, absU);
    const rowTinajaU = uNorm * 5.5;

    const hRowOff = row * TILE_HEIGHT_SAMPLES;
    const mRow = row - 1;
    const mRowOff = mRow * TILE_MATERIAL_SAMPLES;

    for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
      const macroFbm = fbm2(ctx.builderSeed, colMacroX[col] as number, macroY, ctx.builderOctaves);
      const arroyoCenterU = (colArroyoWave[col] as number) + macroFbm * 0.22;
      const arroyoDist = Math.abs(uNorm - arroyoCenterU);
      const arroyoMask = 1 - smoothstep(0.03, 0.13, arroyoDist);

      const tinajaWave = (colTinajaSin[col] as number) * dcos(rowTinajaU + macroFbm * 2.0);
      const tinajaMask = arroyoMask * smoothstep(0.36, 0.74, tinajaWave) * rowTinajaEdge;

      let screeRippleH = 0;
      let badlandField = 0.36;
      let ridgeField = 0.3;
      if (localOct && hoodooOct) {
        screeRippleH = fbm2(ctx.fbmSeed, colLx[col] as number, ly, localOct) * amp * 0.014;
        const hx = colHx[col] as number;
        const broadFbm = fbm2(badlandsFbmSeed, hx, hy, hoodooOct) * 0.5 + 0.5;
        ridgeField = ridged2(ctx.ridgedSeed, hx, hy, hoodooOct);
        badlandField = broadFbm * 0.55 + ridgeField * 0.45;
      }

      const notInArroyo = 1 - arroyoMask * 0.9;
      const benchRaw = smoothstep(0.22, 0.9, badlandField) * notInArroyo;
      const benchMask = smoothStrataSteps(benchRaw);
      const hoodooMask =
        smoothstep(0.48, 0.94, ridgeField) * smoothstep(0.28, 0.78, badlandField) * notInArroyo;

      const flatFloorH = (0.04 + 0.04 * (macroFbm * 0.5 + 0.5) + rowRimLift) * amp + screeRippleH;
      const sculptedH = (benchMask * 0.38 + hoodooMask * 0.3) * amp;
      const arroyoFloorH = (0.012 + 0.014 * (macroFbm * 0.5 + 0.5)) * amp + screeRippleH * 0.35;

      const landH =
        (flatFloorH + sculptedH) * (1 - arroyoMask * 0.68) + arroyoFloorH * (arroyoMask * 0.68);
      const h = landH * (1 - tinajaMask) + tinajaBedH * tinajaMask;

      heights[hRowOff + col] = h;
      if (h < minH) minH = h;
      if (h > maxH) maxH = h;
      const mCol = col - 1;
      if (mRow >= 0 && mRow < TILE_MATERIAL_SAMPLES && mCol >= 0 && mCol < TILE_MATERIAL_SAMPLES) {
        material[mRowOff + mCol] = classifyBadlandsMaterial(ctx, h, benchMask, hoodooMask);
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

function badlandsGenerateOverview(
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
      const sample = badlandsSampleCoarse(ctx, sNorm, uNorm);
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

function badlandsGroundFor(ctx: RingContext): Ground {
  const C = ctx.spec.circumferenceM;
  const halfW = ctx.halfWidthM;
  const evalAtAbs = (sAbsM: number, uM: number): number => {
    const sWrapM = floorMod(sAbsM, C);
    return evalBadlandsSample(
      ctx,
      sWrapM,
      sWrapM / C,
      uM,
      clamp(uM * ctx.invHalfWidthM, -1, 1),
      TERRAIN_OCTAVES,
    ).heightM;
  };
  const sampleAt = (ts0: number, s: number, u: number): number =>
    badlandsHeightAt(ctx, ts0, s, clamp(u, -halfW, halfW), TERRAIN_OCTAVES);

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

/** Built-in Painted Badlands & Hoodoos pluggable world generator (`'badlands-hoodoos-v1'`, #2219). */
export const badlandsHoodoosV1Generator: WorldGenerator = Object.freeze({
  id: 'badlands-hoodoos-v1',
  label: 'Painted Badlands & Hoodoos',
  summary:
    'Bryce-Canyon stratified terracotta and ochre sandstone benches, eroded fluted hoodoo pillars, incised dry arroyos, and sweeping red-rock flats.',
  supportsEnds: Object.freeze(['rim', 'caps'] as const),
  heightAt: badlandsHeightAt,
  materialAt: badlandsMaterialAt,
  sampleCoarse: badlandsSampleCoarse,
  generateTile: badlandsGenerateTile,
  generateOverview: badlandsGenerateOverview,
  groundFor: badlandsGroundFor,
});

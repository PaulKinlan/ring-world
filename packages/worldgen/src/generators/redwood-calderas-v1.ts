// Pluggable Redwood Mist Calderas world generator (`'redwood-calderas-v1'`, #2219).
// Monumental ancient ringed caldera basins with lush sheltering mist-basin floors, stepped
// crater-rim amphitheaters, radial erosion gullies, warm thermal-spring lakes, and full
// Open Ring & O'Neill Option A/B 3L+3W grounding.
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
import { BAND_MULLION_HALF_PHASE, sampleWindowBand } from './oneill-banded-v1.ts';
import { evalRedwoodCalderasTileWasm } from './redwood-calderas-wasm/runtime.ts';
import type { WorldGenerator } from './types.ts';

const TWO_PI = 2 * Math.PI;
const INV_TILE_BASE = 1 / TILE_BASE_M;
const INV_LOCAL_CELL0 = 1 / LOCAL_CELL0_M;
const CAPSULE_NORMAL_EPS_M = 0.25;
const CAPSULE_MAX_SWEEP_STEPS = 512;
const WINDOW_DECK_HEIGHT_M = -8.0;
const MULLION_RIB_HEIGHT_M = 2.5;
const LAND_SHOULDER_PHASE = 0.065;

interface RedwoodCalderaEval {
  readonly heightM: number;
  readonly rimWallMask: number;
  readonly shoreMask: number;
  readonly isWindow: boolean;
  readonly isMullion: boolean;
  readonly amp: number;
}

function calderaAmplitudeM(ctx: RingContext): number {
  const r = Number.isFinite(ctx.spec.radiusM) && ctx.spec.radiusM > 0 ? ctx.spec.radiusM : 3_259.5;
  if (ctx.spec.ends === 'caps') {
    return clamp(r * 0.03, 52, 185);
  }
  return clamp(r * 0.00044, 280, 560);
}

function calderaCellPeriodS(ctx: RingContext): number {
  // Strictly even integer caldera-rim gully & terrace wavelength (~2,200 m open / ~1,150 m caps)
  // keeping coarse CDLOD L3 slopes < 2.0 and L0 slopes < 2.2.
  const targetM = ctx.spec.ends === 'caps' ? 1_150 : 2_200;
  return Math.max(10, Math.round(ctx.spec.circumferenceM / (targetM * 2)) * 2);
}

function calderaBasinPeriodS(ctx: RingContext): number {
  // Strictly even integer so both primary and half-harmonic caldera chains wrap at s = 0 / C.
  return Math.max(4, Math.min(20, Math.round(ctx.builderPeriodS * 0.4) * 2));
}

function evalOptionBStripBlend(
  ctx: RingContext,
  sWrapM: number,
  rawHeightM: number,
): { readonly heightM: number; readonly isWindow: boolean; readonly isMullion: boolean } {
  const wb = sampleWindowBand(ctx.spec, sWrapM);
  if (!wb.active) {
    return { heightM: rawHeightM, isWindow: false, isMullion: false };
  }
  const mullionMask = 1 - smoothstep(0, BAND_MULLION_HALF_PHASE, wb.edgeDistancePhase);
  if (wb.isWindow) {
    const h = WINDOW_DECK_HEIGHT_M + mullionMask * (MULLION_RIB_HEIGHT_M - WINDOW_DECK_HEIGHT_M);
    return { heightM: h, isWindow: true, isMullion: mullionMask > 0.35 };
  }
  const shoulder = smoothstep(BAND_MULLION_HALF_PHASE, LAND_SHOULDER_PHASE, wb.edgeDistancePhase);
  const h = MULLION_RIB_HEIGHT_M + (rawHeightM - MULLION_RIB_HEIGHT_M) * shoulder;
  return { heightM: h, isWindow: false, isMullion: mullionMask > 0.45 };
}

function evalRedwoodCalderaSample(
  ctx: RingContext,
  sWrapM: number,
  sNorm: number,
  uM: number,
  uNorm: number,
  octaves: number,
): RedwoodCalderaEval {
  const amp = calderaAmplitudeM(ctx);
  const cPeriod = calderaCellPeriodS(ctx);
  const basinCount = calderaBasinPeriodS(ctx);
  const absU = Math.abs(uNorm);

  // 1. Chain of ancient ringed caldera amphitheaters along the ring (smoothly periodic at s = 0/C).
  const macroX = sNorm * ctx.builderPeriodS;
  const macroY = uNorm * 2.0;
  const macroFbm = fbm2(ctx.builderSeed, macroX, macroY, ctx.builderOctaves);

  const basinPhase = sNorm * TWO_PI * basinCount + ctx.builderBandPhase;
  const ringWave = 0.5 - 0.5 * dcos(basinPhase);
  const centerU = 0.2 * dsin(basinPhase * 0.5) + macroFbm * 0.14;
  const radialDist = dhypot(ringWave * 0.92, (uNorm - centerU) * 1.32);

  // 2. Stepped crater-rim amphitheaters, radial erosion gullies & thermal-spring basin floors.
  const safeOct = Math.max(0, Math.min(4, Math.floor(octaves)));
  let detailH = 0;
  let gullyRidge = 0.4;
  let floorFbm = 0.5;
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
    detailH = fbm2(ctx.fbmSeed, lx, ly, localOct) * amp * 0.01;

    const caldOct = {
      octaves: 1,
      lacunarity: 2 as const,
      gain: 0.5,
      firstPeriodX: cPeriod,
      firstPeriodY: 0,
    };
    const cx = sNorm * cPeriod;
    const cy = uM * (cPeriod / ctx.spec.circumferenceM);
    gullyRidge = ridged2(ctx.ridgedSeed, cx, cy, caldOct);
    floorFbm = fbm2((ctx.builderSeed + 709) >>> 0, cx, cy, caldOct) * 0.5 + 0.5;
  }

  // Central thermal-spring crater lake (`radialDist < 0.24`), sheltered redwood mist floor (`0.18..0.46`),
  // and stepped crater-rim amphitheater wall (`0.38..0.72`).
  const centralLake =
    (1 - smoothstep(0.1, 0.27, radialDist)) *
    (1 - smoothstep(0.32, 0.56, floorFbm)) *
    (1 - smoothstep(0.68, 0.9, absU));
  const springPool = (1 - smoothstep(0.06, 0.15, radialDist)) * (1 - smoothstep(0.7, 0.92, absU));
  const lakeMask = clamp(Math.max(centralLake, springPool * 0.95), 0, 1);

  const craterCollar =
    smoothstep(0.34, 0.56, radialDist) * (1 - smoothstep(0.64, 0.92, radialDist));
  const amphitheaterStep =
    smoothstep(0.28, 0.46, craterCollar) * 0.52 + smoothstep(0.58, 0.78, craterCollar) * 0.48;
  const rimBackdrop = smoothstep(0.68, 0.96, absU);
  const rimWallMask = clamp(
    Math.max(
      amphitheaterStep * (0.65 + 0.35 * gullyRidge),
      rimBackdrop * smoothstep(0.36, 0.78, gullyRidge),
    ) *
      (1 - lakeMask),
    0,
    1,
  );

  const mistFloorH =
    (0.036 + 0.064 * smoothstep(0.2, 0.85, floorFbm) + 0.028 * (macroFbm * 0.5 + 0.5)) * amp +
    detailH;
  const craterRimH =
    amphitheaterStep * (0.36 + 0.3 * (0.55 * floorFbm + 0.45 * gullyRidge)) * amp +
    rimBackdrop * (0.28 + 0.26 * floorFbm) * amp;
  const lakeBedH = -clamp(amp * 0.036, 6.0, 16.0) - 3.5 * springPool;

  const rawHeightM = (mistFloorH + craterRimH) * (1 - lakeMask) + lakeBedH * lakeMask;
  const optB = evalOptionBStripBlend(ctx, sWrapM, rawHeightM);
  const shoreMask = smoothstep(0.16, 0.42, lakeMask) * (1 - smoothstep(0.42, 0.7, lakeMask));

  return {
    heightM: optB.heightM,
    rimWallMask,
    shoreMask,
    isWindow: optB.isWindow,
    isMullion: optB.isMullion,
    amp,
  };
}

function classifyCalderaMaterial(
  ctx: RingContext,
  heightM: number,
  rimWallMask: number,
  shoreMask: number,
  isWindow: boolean,
  isMullion: boolean,
  amp: number,
): MaterialId {
  const ids = ctx.materialIds;
  if (isWindow || isMullion) return ids.foundation;
  if (heightM <= SEA_LEVEL_M) return ids.water;
  if (shoreMask > 0.16 && heightM < 10.5) return ids.sand;
  if (rimWallMask > 0.36 || heightM > amp * 0.48) return ids.rock;
  return ids.grass;
}

function calderaHeightAt(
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
  return evalRedwoodCalderaSample(ctx, sWrapM, sNorm, safeU, uNorm, octaves).heightM;
}

function calderaMaterialAt(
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
  const sample = evalRedwoodCalderaSample(ctx, sWrapM, sNorm, safeU, uNorm, TERRAIN_OCTAVES);
  const h = heightM !== undefined && Number.isFinite(heightM) ? heightM : sample.heightM;
  return classifyCalderaMaterial(
    ctx,
    h,
    sample.rimWallMask,
    sample.shoreMask,
    sample.isWindow,
    sample.isMullion,
    sample.amp,
  );
}

function calderaSampleCoarse(ctx: RingContext, sNorm: number, uNorm: number): CoarseSample {
  const safeS = Number.isFinite(sNorm) ? floorMod(sNorm, 1) : 0;
  const safeU = Number.isFinite(uNorm) ? clamp(uNorm, -1, 1) : 0;
  const sWrapM = safeS * ctx.spec.circumferenceM;
  const uM = safeU * ctx.halfWidthM;
  const sample = evalRedwoodCalderaSample(ctx, sWrapM, safeS, uM, safeU, 3);
  const material = classifyCalderaMaterial(
    ctx,
    sample.heightM,
    sample.rimWallMask,
    sample.shoreMask,
    sample.isWindow,
    sample.isMullion,
    sample.amp,
  );
  const water = !sample.isWindow && !sample.isMullion && sample.heightM <= SEA_LEVEL_M;
  const albedo: readonly [number, number, number] = sample.isWindow
    ? [0.14, 0.22, 0.3]
    : sample.isMullion
      ? [0.36, 0.4, 0.44]
      : water
        ? [0.1, 0.44, 0.42]
        : material === ctx.materialIds.sand
          ? [0.66, 0.58, 0.46]
          : material === ctx.materialIds.rock
            ? [0.38, 0.32, 0.28]
            : [0.14, 0.34, 0.18];
  return { heightM: sample.heightM, albedo, water, material };
}

const colMacroX = new Float64Array(TILE_HEIGHT_SAMPLES);
const colLx = new Float64Array(TILE_HEIGHT_SAMPLES);
const colCx = new Float64Array(TILE_HEIGHT_SAMPLES);
const colRingWave = new Float64Array(TILE_HEIGHT_SAMPLES);
const colCenterWave = new Float64Array(TILE_HEIGHT_SAMPLES);
const colShoulder = new Float64Array(TILE_HEIGHT_SAMPLES);
const colWindowH = new Float64Array(TILE_HEIGHT_SAMPLES);
const colIsWindow = new Uint8Array(TILE_HEIGHT_SAMPLES);
const colIsMullion = new Uint8Array(TILE_HEIGHT_SAMPLES);

function calderaGenerateTile(ctx: RingContext, key: TileKey): TileData {
  const { level, ts, tu } = key;
  assertTileLevel(level);
  if (!Number.isSafeInteger(ts) || !Number.isSafeInteger(tu)) {
    throw new RangeError(
      `redwood-calderas-v1: tile coordinates (${ts}, ${tu}) must be safe integers`,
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
  const amp = calderaAmplitudeM(ctx);
  const cPeriod = calderaCellPeriodS(ctx);
  const cScaleU = cPeriod * invC;
  const basinCount = calderaBasinPeriodS(ctx);
  const baseLakeBedH = -clamp(amp * 0.036, 6.0, 16.0);
  const floorSeed = (ctx.builderSeed + 709) >>> 0;

  const wasmRes = evalRedwoodCalderasTileWasm(
    ctx,
    step,
    wrappedTs,
    tu,
    safeOct,
    amp,
    cPeriod,
    basinCount,
    baseLakeBedH,
  );
  if (wasmRes !== null) {
    return {
      key,
      ringKey: ctx.ringKey,
      heights: wasmRes.heights,
      material: wasmRes.material,
      minH: wasmRes.minH,
      maxH: wasmRes.maxH,
    };
  }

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
  const caldOct =
    safeOct > 0
      ? {
          octaves: 1,
          lacunarity: 2 as const,
          gain: 0.5,
          firstPeriodX: cPeriod,
          firstPeriodY: 0,
        }
      : null;

  let optBActive = false;
  for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
    const sWrapM = floorMod(baseSM + (col - 1) * step, c);
    const sNorm = sWrapM * invC;
    const basinPhase = sNorm * TWO_PI * basinCount + ctx.builderBandPhase;
    colMacroX[col] = sNorm * ctx.builderPeriodS;
    colLx[col] = sWrapM * INV_LOCAL_CELL0;
    colCx[col] = sNorm * cPeriod;
    colRingWave[col] = (0.5 - 0.5 * dcos(basinPhase)) * 0.92;
    colCenterWave[col] = 0.2 * dsin(basinPhase * 0.5);
    const wb = sampleWindowBand(ctx.spec, sWrapM);
    if (wb.active) {
      optBActive = true;
      const mullionMask = 1 - smoothstep(0, BAND_MULLION_HALF_PHASE, wb.edgeDistancePhase);
      if (wb.isWindow) {
        colIsWindow[col] = 1;
        colIsMullion[col] = mullionMask > 0.35 ? 1 : 0;
        colWindowH[col] =
          WINDOW_DECK_HEIGHT_M + mullionMask * (MULLION_RIB_HEIGHT_M - WINDOW_DECK_HEIGHT_M);
        colShoulder[col] = 0;
      } else {
        colIsWindow[col] = 0;
        colIsMullion[col] = mullionMask > 0.45 ? 1 : 0;
        colWindowH[col] = 0;
        colShoulder[col] = smoothstep(
          BAND_MULLION_HALF_PHASE,
          LAND_SHOULDER_PHASE,
          wb.edgeDistancePhase,
        );
      }
    } else {
      colIsWindow[col] = 0;
      colIsMullion[col] = 0;
      colWindowH[col] = 0;
      colShoulder[col] = 1;
    }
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
    const cy = uM * cScaleU;
    const rowLakeFade = 1 - smoothstep(0.68, 0.9, absU);
    const rowSpringFade = 1 - smoothstep(0.7, 0.92, absU);
    const rimBackdrop = smoothstep(0.68, 0.96, absU);

    const hRowOff = row * TILE_HEIGHT_SAMPLES;
    const mRow = row - 1;
    const mRowOff = mRow * TILE_MATERIAL_SAMPLES;

    for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
      const isWin = optBActive && colIsWindow[col] === 1;
      const isMul = optBActive && colIsMullion[col] === 1;
      let h: number;
      let rimWallMask = 0;
      let shoreMask = 0;
      if (isWin) {
        h = colWindowH[col] as number;
      } else {
        const macroFbm = fbm2(
          ctx.builderSeed,
          colMacroX[col] as number,
          macroY,
          ctx.builderOctaves,
        );
        const centerU = (colCenterWave[col] as number) + macroFbm * 0.14;
        const radialDist = dhypot(colRingWave[col] as number, (uNorm - centerU) * 1.32);

        let detailH = 0;
        let gullyRidge = 0.4;
        let floorFbm = 0.5;
        if (localOct && caldOct) {
          detailH = fbm2(ctx.fbmSeed, colLx[col] as number, ly, localOct) * amp * 0.01;
          const cx = colCx[col] as number;
          gullyRidge = ridged2(ctx.ridgedSeed, cx, cy, caldOct);
          floorFbm = fbm2(floorSeed, cx, cy, caldOct) * 0.5 + 0.5;
        }

        const centralLake =
          (1 - smoothstep(0.1, 0.27, radialDist)) *
          (1 - smoothstep(0.32, 0.56, floorFbm)) *
          rowLakeFade;
        const springPool = (1 - smoothstep(0.06, 0.15, radialDist)) * rowSpringFade;
        const lakeMask = clamp(Math.max(centralLake, springPool * 0.95), 0, 1);

        const craterCollar =
          smoothstep(0.34, 0.56, radialDist) * (1 - smoothstep(0.64, 0.92, radialDist));
        const amphitheaterStep =
          smoothstep(0.28, 0.46, craterCollar) * 0.52 + smoothstep(0.58, 0.78, craterCollar) * 0.48;
        rimWallMask = clamp(
          Math.max(
            amphitheaterStep * (0.65 + 0.35 * gullyRidge),
            rimBackdrop * smoothstep(0.36, 0.78, gullyRidge),
          ) *
            (1 - lakeMask),
          0,
          1,
        );

        const mistFloorH =
          (0.036 + 0.064 * smoothstep(0.2, 0.85, floorFbm) + 0.028 * (macroFbm * 0.5 + 0.5)) * amp +
          detailH;
        const craterRimH =
          amphitheaterStep * (0.36 + 0.3 * (0.55 * floorFbm + 0.45 * gullyRidge)) * amp +
          rimBackdrop * (0.28 + 0.26 * floorFbm) * amp;
        const lakeBedH = baseLakeBedH - 3.5 * springPool;

        const rawH = (mistFloorH + craterRimH) * (1 - lakeMask) + lakeBedH * lakeMask;
        h = optBActive
          ? MULLION_RIB_HEIGHT_M + (rawH - MULLION_RIB_HEIGHT_M) * (colShoulder[col] as number)
          : rawH;
        shoreMask = smoothstep(0.16, 0.42, lakeMask) * (1 - smoothstep(0.42, 0.7, lakeMask));
      }

      heights[hRowOff + col] = h;
      if (h < minH) minH = h;
      if (h > maxH) maxH = h;
      const mCol = col - 1;
      if (mRow >= 0 && mRow < TILE_MATERIAL_SAMPLES && mCol >= 0 && mCol < TILE_MATERIAL_SAMPLES) {
        material[mRowOff + mCol] = classifyCalderaMaterial(
          ctx,
          h,
          rimWallMask,
          shoreMask,
          isWin,
          isMul,
          amp,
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

function calderaGenerateOverview(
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
      const sample = calderaSampleCoarse(ctx, sNorm, uNorm);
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

function calderaGroundFor(ctx: RingContext): Ground {
  const C = ctx.spec.circumferenceM;
  const halfW = ctx.halfWidthM;
  const evalAtAbs = (sAbsM: number, uM: number): number => {
    const sWrapM = floorMod(sAbsM, C);
    return evalRedwoodCalderaSample(
      ctx,
      sWrapM,
      sWrapM / C,
      uM,
      clamp(uM * ctx.invHalfWidthM, -1, 1),
      TERRAIN_OCTAVES,
    ).heightM;
  };
  const sampleAt = (ts0: number, s: number, u: number): number =>
    calderaHeightAt(ctx, ts0, s, clamp(u, -halfW, halfW), TERRAIN_OCTAVES);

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

/** Built-in Redwood Mist Calderas pluggable world generator (`'redwood-calderas-v1'`, #2219). */
export const redwoodCalderasV1Generator: WorldGenerator = Object.freeze({
  id: 'redwood-calderas-v1',
  label: 'Redwood Mist Calderas',
  summary:
    'Monumental ancient ringed caldera basins with lush sheltering mist-basin floors, stepped crater-rim amphitheaters, radial erosion gullies, and thermal-spring lakes.',
  supportsEnds: Object.freeze(['rim', 'caps'] as const),
  heightAt: calderaHeightAt,
  materialAt: calderaMaterialAt,
  sampleCoarse: calderaSampleCoarse,
  generateTile: calderaGenerateTile,
  generateOverview: calderaGenerateOverview,
  groundFor: calderaGroundFor,
});

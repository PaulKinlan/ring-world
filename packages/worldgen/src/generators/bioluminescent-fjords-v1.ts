// Pluggable Bioluminescent Fjords world generator (`'bioluminescent-fjords-v1'`, #2219).
// Steep-walled coastal fjords with deep luminous tidal channels, hanging-valley waterfall benches,
// sculpted sea-arch headlands, snow-dusted high cirques, and O'Neill Option B 3L+3W compatibility.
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
import { evalBioluminescentFjordsTileWasm } from './bioluminescent-fjords-wasm/runtime.ts';
import { BAND_MULLION_HALF_PHASE, sampleWindowBand } from './oneill-banded-v1.ts';
import type { WorldGenerator } from './types.ts';

const TWO_PI = 2 * Math.PI;
const INV_TILE_BASE = 1 / TILE_BASE_M;
const INV_LOCAL_CELL0 = 1 / LOCAL_CELL0_M;
const CAPSULE_NORMAL_EPS_M = 0.25;
const CAPSULE_MAX_SWEEP_STEPS = 512;
const WINDOW_DECK_HEIGHT_M = -8.0;
const MULLION_RIB_HEIGHT_M = 2.5;
const LAND_SHOULDER_PHASE = 0.065;

interface BioluminescentFjordEval {
  readonly heightM: number;
  readonly wallMask: number;
  readonly shoreMask: number;
  readonly isWindow: boolean;
  readonly isMullion: boolean;
  readonly amp: number;
}

function fjordAmplitudeM(ctx: RingContext): number {
  const r = Number.isFinite(ctx.spec.radiusM) && ctx.spec.radiusM > 0 ? ctx.spec.radiusM : 3_259.5;
  if (ctx.spec.ends === 'caps') {
    return clamp(r * 0.032, 55, 190);
  }
  return clamp(r * 0.00046, 290, 590);
}

function fjordCellPeriodS(ctx: RingContext): number {
  // Strictly even integer fjord headland & hanging-valley wavelength (~2,100 m open / ~1,100 m caps)
  // keeping coarse CDLOD L3 slopes < 2.0 and L0 slopes < 2.2.
  const targetM = ctx.spec.ends === 'caps' ? 1_100 : 2_100;
  return Math.max(10, Math.round(ctx.spec.circumferenceM / (targetM * 2)) * 2);
}

function fjordArmPeriodS(ctx: RingContext): number {
  // Strictly even integer so both primary and half-harmonic fjord arms wrap at s = 0 / C.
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

function evalBioluminescentFjordSample(
  ctx: RingContext,
  sWrapM: number,
  sNorm: number,
  uM: number,
  uNorm: number,
  octaves: number,
): BioluminescentFjordEval {
  const amp = fjordAmplitudeM(ctx);
  const fPeriod = fjordCellPeriodS(ctx);
  const armCount = fjordArmPeriodS(ctx);
  const absU = Math.abs(uNorm);

  // 1. Winding main bioluminescent fjord channel & branching coastal side-arms.
  const macroX = sNorm * ctx.builderPeriodS;
  const macroY = uNorm * 2.0;
  const macroFbm = fbm2(ctx.builderSeed, macroX, macroY, ctx.builderOctaves);

  const armPhase = sNorm * TWO_PI * armCount + ctx.builderBandPhase;
  const trunkCenterU = 0.22 * dsin(armPhase) + 0.1 * dcos(armPhase * 0.5) + macroFbm * 0.14;
  const sideArmWave =
    dcos(armPhase * 0.5 + 0.6) * 0.55 + dsin(armPhase - 0.4) * 0.45 + macroFbm * 0.35;
  const trunkDist = Math.abs(uNorm - trunkCenterU);

  // 2. Hanging-valley benches, sculpted sea-arch headlands & steep cirque headwalls.
  const safeOct = Math.max(0, Math.min(4, Math.floor(octaves)));
  let detailH = 0;
  let fjordRidge = 0.4;
  let benchFbm = 0.5;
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
    detailH = fbm2(ctx.fbmSeed, lx, ly, localOct) * amp * 0.011;

    const fjordOct = {
      octaves: 1,
      lacunarity: 2 as const,
      gain: 0.5,
      firstPeriodX: fPeriod,
      firstPeriodY: 0,
    };
    const fx = sNorm * fPeriod;
    const fy = uM * (fPeriod / ctx.spec.circumferenceM);
    fjordRidge = ridged2(ctx.ridgedSeed, fx, fy, fjordOct);
    benchFbm = fbm2((ctx.builderSeed + 613) >>> 0, fx, fy, fjordOct) * 0.5 + 0.5;
  }

  const trunkWater = (1 - smoothstep(0.06, 0.22, trunkDist)) * (1 - smoothstep(0.7, 0.92, absU));
  const sideFjord =
    smoothstep(0.42, 0.82, sideArmWave) *
    smoothstep(0.14, 0.36, trunkDist) *
    (1 - smoothstep(0.56, 0.78, absU));
  const fjordWaterMask = clamp(Math.max(trunkWater, sideFjord * 0.92), 0, 1);

  const benchLevel =
    smoothstep(0.26, 0.44, benchFbm) * 0.45 + smoothstep(0.62, 0.8, benchFbm) * 0.55;
  const headlandRidge = smoothstep(0.56, 0.9, fjordRidge) * (1 - fjordWaterMask * 0.75);
  const cirqueMask = smoothstep(0.52, 0.88, absU + macroFbm * 0.08);

  const benchH = (0.045 + 0.28 * benchLevel + 0.16 * headlandRidge) * amp + detailH;
  const cirqueH = cirqueMask * (0.26 + 0.46 * (0.55 * benchFbm + 0.45 * fjordRidge)) * amp;
  const fjordBedH = -clamp(amp * 0.044, 8.0, 22.0) - 4.0 * trunkWater;

  const rawHeightM =
    benchH * (1 - fjordWaterMask) +
    fjordBedH * fjordWaterMask +
    cirqueH * (1 - fjordWaterMask * 0.85);
  const optB = evalOptionBStripBlend(ctx, sWrapM, rawHeightM);

  const wallMask = clamp(
    Math.max(
      headlandRidge * 0.9,
      cirqueMask * smoothstep(0.35, 0.75, fjordRidge),
      smoothstep(0.16, 0.52, fjordWaterMask) * (1 - smoothstep(0.52, 0.78, fjordWaterMask)) * 0.7,
    ),
    0,
    1,
  );
  const shoreMask =
    smoothstep(0.18, 0.44, fjordWaterMask) * (1 - smoothstep(0.44, 0.72, fjordWaterMask));

  return {
    heightM: optB.heightM,
    wallMask,
    shoreMask,
    isWindow: optB.isWindow,
    isMullion: optB.isMullion,
    amp,
  };
}

function classifyFjordMaterial(
  ctx: RingContext,
  heightM: number,
  wallMask: number,
  shoreMask: number,
  isWindow: boolean,
  isMullion: boolean,
  amp: number,
): MaterialId {
  const ids = ctx.materialIds;
  if (isWindow || isMullion) return ids.foundation;
  if (heightM <= SEA_LEVEL_M) return ids.water;
  if (shoreMask > 0.18 && heightM < 9.5) return ids.sand;
  if (heightM > amp * 0.54) return ids.snow;
  if (wallMask > 0.34 || heightM > amp * 0.28) return ids.rock;
  return ids.grass;
}

function fjordHeightAt(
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
  return evalBioluminescentFjordSample(ctx, sWrapM, sNorm, safeU, uNorm, octaves).heightM;
}

function fjordMaterialAt(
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
  const sample = evalBioluminescentFjordSample(ctx, sWrapM, sNorm, safeU, uNorm, TERRAIN_OCTAVES);
  const h = heightM !== undefined && Number.isFinite(heightM) ? heightM : sample.heightM;
  return classifyFjordMaterial(
    ctx,
    h,
    sample.wallMask,
    sample.shoreMask,
    sample.isWindow,
    sample.isMullion,
    sample.amp,
  );
}

function fjordSampleCoarse(ctx: RingContext, sNorm: number, uNorm: number): CoarseSample {
  const safeS = Number.isFinite(sNorm) ? floorMod(sNorm, 1) : 0;
  const safeU = Number.isFinite(uNorm) ? clamp(uNorm, -1, 1) : 0;
  const sWrapM = safeS * ctx.spec.circumferenceM;
  const uM = safeU * ctx.halfWidthM;
  const sample = evalBioluminescentFjordSample(ctx, sWrapM, safeS, uM, safeU, 3);
  const material = classifyFjordMaterial(
    ctx,
    sample.heightM,
    sample.wallMask,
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
        ? [0.06, 0.36, 0.48]
        : material === ctx.materialIds.snow
          ? [0.86, 0.92, 0.97]
          : material === ctx.materialIds.sand
            ? [0.32, 0.44, 0.46]
            : material === ctx.materialIds.rock
              ? [0.28, 0.32, 0.36]
              : [0.18, 0.42, 0.24];
  return { heightM: sample.heightM, albedo, water, material };
}

const colMacroX = new Float64Array(TILE_HEIGHT_SAMPLES);
const colLx = new Float64Array(TILE_HEIGHT_SAMPLES);
const colFx = new Float64Array(TILE_HEIGHT_SAMPLES);
const colTrunkWave = new Float64Array(TILE_HEIGHT_SAMPLES);
const colSideWave = new Float64Array(TILE_HEIGHT_SAMPLES);
const colShoulder = new Float64Array(TILE_HEIGHT_SAMPLES);
const colWindowH = new Float64Array(TILE_HEIGHT_SAMPLES);
const colIsWindow = new Uint8Array(TILE_HEIGHT_SAMPLES);
const colIsMullion = new Uint8Array(TILE_HEIGHT_SAMPLES);

function fjordGenerateTile(ctx: RingContext, key: TileKey): TileData {
  const { level, ts, tu } = key;
  assertTileLevel(level);
  if (!Number.isSafeInteger(ts) || !Number.isSafeInteger(tu)) {
    throw new RangeError(
      `bioluminescent-fjords-v1: tile coordinates (${ts}, ${tu}) must be safe integers`,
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
  const amp = fjordAmplitudeM(ctx);
  const fPeriod = fjordCellPeriodS(ctx);
  const fScaleU = fPeriod * invC;
  const armCount = fjordArmPeriodS(ctx);
  const baseBedH = -clamp(amp * 0.044, 8.0, 22.0);
  const benchSeed = (ctx.builderSeed + 613) >>> 0;

  const wasmRes = evalBioluminescentFjordsTileWasm(
    ctx,
    step,
    wrappedTs,
    tu,
    safeOct,
    amp,
    fPeriod,
    armCount,
    baseBedH,
  );
  if (wasmRes !== null) {
    return {
      ringKey: ctx.ringKey,
      key,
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
  const fjordOct =
    safeOct > 0
      ? {
          octaves: 1,
          lacunarity: 2 as const,
          gain: 0.5,
          firstPeriodX: fPeriod,
          firstPeriodY: 0,
        }
      : null;

  let optBActive = false;
  for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
    const sWrapM = floorMod(baseSM + (col - 1) * step, c);
    const sNorm = sWrapM * invC;
    const armPhase = sNorm * TWO_PI * armCount + ctx.builderBandPhase;
    colMacroX[col] = sNorm * ctx.builderPeriodS;
    colLx[col] = sWrapM * INV_LOCAL_CELL0;
    colFx[col] = sNorm * fPeriod;
    colTrunkWave[col] = 0.22 * dsin(armPhase) + 0.1 * dcos(armPhase * 0.5);
    colSideWave[col] = dcos(armPhase * 0.5 + 0.6) * 0.55 + dsin(armPhase - 0.4) * 0.45;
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
    const fy = uM * fScaleU;
    const rowTrunkFade = 1 - smoothstep(0.7, 0.92, absU);
    const rowSideFade = 1 - smoothstep(0.56, 0.78, absU);

    const hRowOff = row * TILE_HEIGHT_SAMPLES;
    const mRow = row - 1;
    const mRowOff = mRow * TILE_MATERIAL_SAMPLES;

    for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
      const isWin = optBActive && colIsWindow[col] === 1;
      const isMul = optBActive && colIsMullion[col] === 1;
      let h: number;
      let wallMask = 0;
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
        const trunkCenterU = (colTrunkWave[col] as number) + macroFbm * 0.14;
        const sideArmWave = (colSideWave[col] as number) + macroFbm * 0.35;
        const trunkDist = Math.abs(uNorm - trunkCenterU);

        let detailH = 0;
        let fjordRidge = 0.4;
        let benchFbm = 0.5;
        if (localOct && fjordOct) {
          detailH = fbm2(ctx.fbmSeed, colLx[col] as number, ly, localOct) * amp * 0.011;
          const fx = colFx[col] as number;
          fjordRidge = ridged2(ctx.ridgedSeed, fx, fy, fjordOct);
          benchFbm = fbm2(benchSeed, fx, fy, fjordOct) * 0.5 + 0.5;
        }

        const trunkWater = (1 - smoothstep(0.06, 0.22, trunkDist)) * rowTrunkFade;
        const sideFjord =
          smoothstep(0.42, 0.82, sideArmWave) * smoothstep(0.14, 0.36, trunkDist) * rowSideFade;
        const fjordWaterMask = clamp(Math.max(trunkWater, sideFjord * 0.92), 0, 1);

        const benchLevel =
          smoothstep(0.26, 0.44, benchFbm) * 0.45 + smoothstep(0.62, 0.8, benchFbm) * 0.55;
        const headlandRidge = smoothstep(0.56, 0.9, fjordRidge) * (1 - fjordWaterMask * 0.75);
        const cirqueMask = smoothstep(0.52, 0.88, absU + macroFbm * 0.08);

        const benchH = (0.045 + 0.28 * benchLevel + 0.16 * headlandRidge) * amp + detailH;
        const cirqueH = cirqueMask * (0.26 + 0.46 * (0.55 * benchFbm + 0.45 * fjordRidge)) * amp;
        const fjordBedH = baseBedH - 4.0 * trunkWater;

        const rawH =
          benchH * (1 - fjordWaterMask) +
          fjordBedH * fjordWaterMask +
          cirqueH * (1 - fjordWaterMask * 0.85);
        h = optBActive
          ? MULLION_RIB_HEIGHT_M + (rawH - MULLION_RIB_HEIGHT_M) * (colShoulder[col] as number)
          : rawH;

        wallMask = clamp(
          Math.max(
            headlandRidge * 0.9,
            cirqueMask * smoothstep(0.35, 0.75, fjordRidge),
            smoothstep(0.16, 0.52, fjordWaterMask) *
              (1 - smoothstep(0.52, 0.78, fjordWaterMask)) *
              0.7,
          ),
          0,
          1,
        );
        shoreMask =
          smoothstep(0.18, 0.44, fjordWaterMask) * (1 - smoothstep(0.44, 0.72, fjordWaterMask));
      }

      heights[hRowOff + col] = h;
      if (h < minH) minH = h;
      if (h > maxH) maxH = h;
      const mCol = col - 1;
      if (mRow >= 0 && mRow < TILE_MATERIAL_SAMPLES && mCol >= 0 && mCol < TILE_MATERIAL_SAMPLES) {
        material[mRowOff + mCol] = classifyFjordMaterial(
          ctx,
          h,
          wallMask,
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

function fjordGenerateOverview(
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
      const sample = fjordSampleCoarse(ctx, sNorm, uNorm);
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

function fjordGroundFor(ctx: RingContext): Ground {
  const C = ctx.spec.circumferenceM;
  const halfW = ctx.halfWidthM;
  const evalAtAbs = (sAbsM: number, uM: number): number => {
    const sWrapM = floorMod(sAbsM, C);
    return evalBioluminescentFjordSample(
      ctx,
      sWrapM,
      sWrapM / C,
      uM,
      clamp(uM * ctx.invHalfWidthM, -1, 1),
      TERRAIN_OCTAVES,
    ).heightM;
  };
  const sampleAt = (ts0: number, s: number, u: number): number =>
    fjordHeightAt(ctx, ts0, s, clamp(u, -halfW, halfW), TERRAIN_OCTAVES);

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

/** Built-in Bioluminescent Fjords pluggable world generator (`'bioluminescent-fjords-v1'`, #2219). */
export const bioluminescentFjordsV1Generator: WorldGenerator = Object.freeze({
  id: 'bioluminescent-fjords-v1',
  label: 'Bioluminescent Fjords',
  summary:
    'Steep-walled coastal fjords with deep luminous tidal channels, hanging-valley waterfall benches, sculpted sea-arch headlands, and snow-dusted high cirques.',
  supportsEnds: Object.freeze(['rim', 'caps'] as const),
  heightAt: fjordHeightAt,
  materialAt: fjordMaterialAt,
  sampleCoarse: fjordSampleCoarse,
  generateTile: fjordGenerateTile,
  generateOverview: fjordGenerateOverview,
  groundFor: fjordGroundFor,
});

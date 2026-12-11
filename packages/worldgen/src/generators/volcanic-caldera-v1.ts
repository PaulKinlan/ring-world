// Pluggable Volcanic Caldera world generator (`'volcanic-caldera-v1'`, #2219).
// Dramatic collapsed caldera rings, steep obsidian-basalt rim walls, sunken turquoise crater
// lakes, and terraced geothermal valley shelves (pairs with `?flags=geothermal-plumes`).
// Pure deterministic math via @arcward/detmath + @arcward/noise (zero Math.sin/cos/exp/pow).
// Seam-free across s = 0 / C and scale-aware across open rings (`rim`) and O'Neill cylinders (`caps`).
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
import type { WorldGenerator } from './types.ts';
import { evalVolcanicCalderaTileWasm } from './volcanic-caldera-wasm/runtime.ts';

const INV_TILE_BASE = 1 / TILE_BASE_M;
const INV_LOCAL_CELL0 = 1 / LOCAL_CELL0_M;
const CAPSULE_NORMAL_EPS_M = 0.25;
const CAPSULE_MAX_SWEEP_STEPS = 512;

interface CalderaEval {
  readonly heightM: number;
  readonly rimWallMask: number;
  readonly isCraterLake: boolean;
  readonly isGeothermalShelf: boolean;
}

function calderaAmplitudeM(ctx: RingContext): number {
  const r = Number.isFinite(ctx.spec.radiusM) && ctx.spec.radiusM > 0 ? ctx.spec.radiusM : 3_259.5;
  if (ctx.spec.ends === 'caps') {
    // Keep caldera peaks strictly <= 12% of cylinder radius.
    return clamp(r * 0.04, 70, 290);
  }
  return clamp(r * 0.00072, 620, 1_350);
}

function calderaCellCountS(ctx: RingContext): number {
  return Math.max(4, Math.min(20, Math.round(ctx.builderPeriodS * 0.75)));
}

function calderaEdgeLiftM(ctx: RingContext, uNorm: number, amp: number): number {
  const absU = Math.abs(uNorm);
  if (absU <= 0.86) return 0;
  const t = smoothstep(0.86, 1.0, absU);
  if (ctx.spec.ends === 'caps') {
    return t * clamp(ctx.spec.radiusM * 0.036, 55, 240);
  }
  return t * amp * 0.28;
}

interface CalderaCellAccum {
  rimPeak: number;
  rimPeakSq: number;
  insideCaldera: number;
  outerSlope: number;
  craterDip: number;
  lakeWeight: number;
  innerRimMask: number;
}

const calderaCellScratch: CalderaCellAccum = {
  rimPeak: 0,
  rimPeakSq: 0,
  insideCaldera: 0,
  outerSlope: 0,
  craterDip: 0,
  lakeWeight: 0,
  innerRimMask: 0,
};

/**
 * Evaluates periodic 3x3 volcanic caldera cells with compact support (`dist < 0.65`, well under
 * the `>= 1.35` minimum distance to non-neighbor cells) and C1 probabilistic-union blending so
 * heightfields stay strictly continuous across `s = 0 / C` and all integer cell borders.
 */
function evalCalderaCellsInto(
  sNorm: number,
  uNorm: number,
  cellsS: number,
  bandPhase: number,
  macroFbm: number,
  out: CalderaCellAccum,
): void {
  const gx = sNorm * cellsS;
  const gy = (uNorm * 0.5 + 0.5) * 3.0;
  const ix0 = Math.floor(gx);
  const iy0 = Math.floor(gy);
  const warp = clamp(macroFbm * 0.03, -0.035, 0.035);

  let rimPeak = 0;
  let rimPeakSq = 0;
  let insideCaldera = 0;
  let outerSlope = 0;
  let craterDip = 0;
  let lakeWeight = 0;
  let innerRimMask = 0;

  for (let dyCell = -1; dyCell <= 1; dyCell++) {
    const cy = iy0 + dyCell;
    const rawDy = gy - cy;
    // Since jy ∈ [0.35, 0.65], rawDy <= -0.30 or rawDy >= 1.30 guarantees |dy| >= 0.65.
    if (rawDy <= -0.3 || rawDy >= 1.3) continue;
    for (let dxCell = -1; dxCell <= 1; dxCell++) {
      const rawCx = ix0 + dxCell;
      const rawDx = gx - rawCx;
      if (rawDx <= -0.3 || rawDx >= 1.3) continue;
      const wCx = floorMod(rawCx, cellsS);
      // Cell center jitter inside [0.35, 0.65] ensures >= 0.70 center spacing & >= 1.35 non-3x3 gap.
      const jx = 0.5 + 0.15 * dsin(wCx * 2.13 + cy * 3.71 + bandPhase);
      const dx = rawDx - jx;
      if (dx >= 0.65 || dx <= -0.65) continue;
      const jy = 0.5 + 0.15 * dcos(wCx * 1.79 - cy * 2.63 + bandPhase * 0.7);
      const dy = rawDy - jy;
      if (dy >= 0.65 || dy <= -0.65) continue;

      const dist = dhypot(dx, dy);
      const rimRadius = 0.25 + 0.03 * dsin(wCx * 1.37 + cy * 2.21);
      const rWarped = dist + warp;
      const cellOuter = 1 - smoothstep(rimRadius, rimRadius + 0.28, rWarped);
      if (cellOuter <= 0) continue;

      const cellRim = 1 - smoothstep(0.0, 0.13, Math.abs(rWarped - rimRadius));
      const cellRimSq = cellRim * cellRim;
      const cellInside = 1 - smoothstep(rimRadius - 0.08, rimRadius - 0.01, rWarped);
      const cellDip = cellInside * (1 - smoothstep(0.0, rimRadius * 0.65, rWarped));
      const cellLake =
        smoothstep(0.55, 0.85, cellInside) *
        (1 - smoothstep(rimRadius * 0.42, rimRadius * 0.68, rWarped));
      const cellInnerRim = smoothstep(rimRadius - 0.1, rimRadius, rWarped) * cellInside;

      outerSlope += cellOuter - outerSlope * cellOuter;
      rimPeak += cellRim - rimPeak * cellRim;
      rimPeakSq += cellRimSq - rimPeakSq * cellRimSq;
      insideCaldera += cellInside - insideCaldera * cellInside;
      craterDip += cellDip - craterDip * cellDip;
      lakeWeight += cellLake - lakeWeight * cellLake;
      innerRimMask += cellInnerRim - innerRimMask * cellInnerRim;
    }
  }

  out.rimPeak = rimPeak;
  out.rimPeakSq = rimPeakSq;
  out.insideCaldera = insideCaldera;
  out.outerSlope = outerSlope;
  out.craterDip = craterDip;
  out.lakeWeight = lakeWeight;
  out.innerRimMask = innerRimMask;
}

function evalCalderaSample(
  ctx: RingContext,
  sWrapM: number,
  sNorm: number,
  uM: number,
  uNorm: number,
  octaves: number,
): CalderaEval {
  const amp = calderaAmplitudeM(ctx);
  const cellsS = calderaCellCountS(ctx);

  // 1. Macro volcanic shield & caldera ring network (exact C periodicity).
  const macroX = sNorm * ctx.builderPeriodS;
  const macroY = uNorm * 2.8;
  const macroFbm = fbm2(ctx.builderSeed, macroX, macroY, ctx.builderOctaves);

  evalCalderaCellsInto(sNorm, uNorm, cellsS, ctx.builderBandPhase, macroFbm, calderaCellScratch);
  const { rimPeak, rimPeakSq, insideCaldera, outerSlope, craterDip, lakeWeight, innerRimMask } =
    calderaCellScratch;

  // Broad stepped geothermal valley shelves between volcanic cones (C1 continuous at integer steps).
  const shelfRaw = clamp((macroFbm * 0.5 + 0.5) * 4, 0, 4);
  const shelfIdx = Math.floor(shelfRaw);
  const shelfFrac = shelfRaw - shelfIdx;
  const shelfHeight = ((shelfIdx + smoothstep(0.7, 0.95, shelfFrac)) / 4) * amp * 0.24;
  const isGeothermalShelf = insideCaldera < 0.1 && rimPeak < 0.25 && shelfFrac < 0.65;

  // 2. Local basalt ridges & volcanic scree detail.
  const safeOct = Math.max(0, Math.min(TERRAIN_OCTAVES, Math.floor(octaves)));
  let detailH = 0;
  if (safeOct > 0) {
    const lx = sWrapM * INV_LOCAL_CELL0;
    const ly = uM * INV_LOCAL_CELL0;
    const localOct =
      safeOct === TERRAIN_OCTAVES
        ? ctx.localOctaves
        : {
            octaves: safeOct,
            lacunarity: ctx.localOctaves.lacunarity,
            gain: ctx.localOctaves.gain,
            firstPeriodX: ctx.localOctaves.firstPeriodX,
            firstPeriodY: 0,
          };
    const fbmLocal = fbm2(ctx.fbmSeed, lx, ly, localOct);
    const ridgeLocal = ridged2(ctx.ridgedSeed, lx, ly, localOct);
    detailH = (fbmLocal * 0.35 + (ridgeLocal - 0.3) * 0.65) * amp * 0.32;
  }

  // Combine volcanic shield, annular basalt rim, collapsed crater floor, and valley shelves.
  const shieldBase = shelfHeight + outerSlope * amp * 0.42 + rimPeakSq * amp * 0.68;
  const craterFloorH = amp * 0.07 - 0.14 * amp * craterDip;
  // Slight coastal sea basin along outer rift channels when oceanFraction is high.
  const riftWaterBias = (0.35 - clamp(ctx.spec.oceanFraction, 0, 1)) * amp * 0.25;
  let heightM =
    shieldBase * (1 - insideCaldera) +
    craterFloorH * insideCaldera +
    detailH * (0.2 + 0.8 * (1 - insideCaldera * 0.75)) +
    riftWaterBias * (1 - outerSlope) +
    calderaEdgeLiftM(ctx, uNorm, amp);

  // Smooth C1 depression for sunken turquoise crater lakes perched in deep caldera floors
  // (replaces hard -4 m boolean cliff with smoothstep blend).
  const lakeSurfaceH = amp * 0.06;
  const lakeDepthBlend =
    lakeWeight * (1 - smoothstep(lakeSurfaceH - 2, lakeSurfaceH + 10, heightM));
  const targetLakeFloorH = lakeSurfaceH - 4 * lakeWeight;
  heightM += (targetLakeFloorH - heightM) * lakeDepthBlend * 0.85;
  const isCraterLake = lakeWeight > 0.35 && heightM <= lakeSurfaceH;

  const rimWallMask = clamp(rimPeak * 1.15 + innerRimMask, 0, 1);

  return { heightM, rimWallMask, isCraterLake, isGeothermalShelf };
}

function classifyCalderaMaterial(
  ctx: RingContext,
  heightM: number,
  rimWallMask: number,
  isCraterLake: boolean,
  isGeothermalShelf: boolean,
): MaterialId {
  const ids = ctx.materialIds;
  if (heightM <= SEA_LEVEL_M || isCraterLake) return ids.water;
  const amp = calderaAmplitudeM(ctx);
  if (heightM > amp * 0.88 && rimWallMask < 0.7) return ids.snow;
  if (rimWallMask > 0.32 || heightM > amp * 0.42) return ids.rock;
  if (isGeothermalShelf && heightM < amp * 0.18) return ids.sand;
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
  return evalCalderaSample(ctx, sWrapM, sNorm, safeU, uNorm, octaves).heightM;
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
  const sample = evalCalderaSample(ctx, sWrapM, sNorm, safeU, uNorm, TERRAIN_OCTAVES);
  const h = heightM !== undefined && Number.isFinite(heightM) ? heightM : sample.heightM;
  return classifyCalderaMaterial(
    ctx,
    h,
    sample.rimWallMask,
    sample.isCraterLake,
    sample.isGeothermalShelf,
  );
}

function calderaSampleCoarse(ctx: RingContext, sNorm: number, uNorm: number): CoarseSample {
  const safeS = Number.isFinite(sNorm) ? floorMod(sNorm, 1) : 0;
  const safeU = Number.isFinite(uNorm) ? clamp(uNorm, -1, 1) : 0;
  const sWrapM = safeS * ctx.spec.circumferenceM;
  const uM = safeU * ctx.halfWidthM;
  const sample = evalCalderaSample(ctx, sWrapM, safeS, uM, safeU, 3);
  const material = classifyCalderaMaterial(
    ctx,
    sample.heightM,
    sample.rimWallMask,
    sample.isCraterLake,
    sample.isGeothermalShelf,
  );
  const water = sample.heightM <= SEA_LEVEL_M || sample.isCraterLake;
  const mat = ctx.materialsById[material];
  const baseRgb = mat ? mat.baseColorRGB : ([0.24, 0.26, 0.24] as const);
  const albedo: readonly [number, number, number] = sample.isCraterLake
    ? [0.08, 0.44, 0.52]
    : water
      ? [0.05, 0.18, 0.32]
      : sample.rimWallMask > 0.4
        ? [0.18, 0.17, 0.19]
        : [clamp(baseRgb[0], 0, 1), clamp(baseRgb[1], 0, 1), clamp(baseRgb[2], 0, 1)];
  return { heightM: sample.heightM, albedo, water, material };
}

const colSNorm = new Float64Array(TILE_HEIGHT_SAMPLES);
const colMacroX = new Float64Array(TILE_HEIGHT_SAMPLES);
const colLx = new Float64Array(TILE_HEIGHT_SAMPLES);

function calderaGenerateTile(ctx: RingContext, key: TileKey): TileData {
  const { level, ts, tu } = key;
  assertTileLevel(level);
  if (!Number.isSafeInteger(ts) || !Number.isSafeInteger(tu)) {
    throw new RangeError(
      `volcanic-caldera-v1: tile coordinates (${ts}, ${tu}) must be safe integers`,
    );
  }
  const step = 1 << level;
  const octaves = octavesForLevel(level);
  const safeOct = Math.max(0, Math.min(TERRAIN_OCTAVES, Math.floor(octaves)));
  const wrappedTs = ctx.tilesAround0 % step === 0 ? floorMod(ts, ctx.tilesAround0 / step) : ts;
  const baseSM = wrappedTs * step * TILE_BASE_M;
  const baseUM = tu * step * TILE_BASE_M;

  const c = ctx.spec.circumferenceM;
  const invC = 1 / c;
  const amp = calderaAmplitudeM(ctx);
  const cellsS = calderaCellCountS(ctx);
  const riftWaterBias = (0.35 - clamp(ctx.spec.oceanFraction, 0, 1)) * amp * 0.25;
  const lakeSurfaceH = amp * 0.06;

  const wasmTile = evalVolcanicCalderaTileWasm(
    ctx,
    step,
    wrappedTs,
    tu,
    safeOct,
    amp,
    cellsS,
    riftWaterBias,
    lakeSurfaceH,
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

  const localOct =
    safeOct === TERRAIN_OCTAVES
      ? ctx.localOctaves
      : safeOct > 0
        ? {
            octaves: safeOct,
            lacunarity: ctx.localOctaves.lacunarity,
            gain: ctx.localOctaves.gain,
            firstPeriodX: ctx.localOctaves.firstPeriodX,
            firstPeriodY: 0,
          }
        : null;

  for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
    const sWrapM = floorMod(baseSM + (col - 1) * step, c);
    const sNorm = sWrapM * invC;
    colSNorm[col] = sNorm;
    colMacroX[col] = sNorm * ctx.builderPeriodS;
    colLx[col] = sWrapM * INV_LOCAL_CELL0;
  }

  const heights = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
  const material = new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES);
  let minH = Number.POSITIVE_INFINITY;
  let maxH = Number.NEGATIVE_INFINITY;

  for (let row = 0; row < TILE_HEIGHT_SAMPLES; row++) {
    const uM = baseUM + (row - 1) * step;
    const uNorm = clamp(uM * ctx.invHalfWidthM, -1, 1);
    const macroY = uNorm * 2.8;
    const ly = uM * INV_LOCAL_CELL0;
    const edgeLift = calderaEdgeLiftM(ctx, uNorm, amp);

    const hRowOff = row * TILE_HEIGHT_SAMPLES;
    const mRow = row - 1;
    const mRowOff = mRow * TILE_MATERIAL_SAMPLES;

    for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
      const sNorm = colSNorm[col] as number;
      const macroFbm = fbm2(ctx.builderSeed, colMacroX[col] as number, macroY, ctx.builderOctaves);
      evalCalderaCellsInto(
        sNorm,
        uNorm,
        cellsS,
        ctx.builderBandPhase,
        macroFbm,
        calderaCellScratch,
      );
      const { rimPeak, rimPeakSq, insideCaldera, outerSlope, craterDip, lakeWeight, innerRimMask } =
        calderaCellScratch;

      const shelfRaw = clamp((macroFbm * 0.5 + 0.5) * 4, 0, 4);
      const shelfIdx = Math.floor(shelfRaw);
      const shelfFrac = shelfRaw - shelfIdx;
      const shelfHeight = ((shelfIdx + smoothstep(0.7, 0.95, shelfFrac)) / 4) * amp * 0.24;
      const isGeothermalShelf = insideCaldera < 0.1 && rimPeak < 0.25 && shelfFrac < 0.65;

      let detailH = 0;
      if (localOct) {
        const lx = colLx[col] as number;
        const fbmLocal = fbm2(ctx.fbmSeed, lx, ly, localOct);
        const ridgeLocal = ridged2(ctx.ridgedSeed, lx, ly, localOct);
        detailH = (fbmLocal * 0.35 + (ridgeLocal - 0.3) * 0.65) * amp * 0.32;
      }

      const shieldBase = shelfHeight + outerSlope * amp * 0.42 + rimPeakSq * amp * 0.68;
      const craterFloorH = amp * 0.07 - 0.14 * amp * craterDip;
      let h =
        shieldBase * (1 - insideCaldera) +
        craterFloorH * insideCaldera +
        detailH * (0.2 + 0.8 * (1 - insideCaldera * 0.75)) +
        riftWaterBias * (1 - outerSlope) +
        edgeLift;

      const lakeDepthBlend = lakeWeight * (1 - smoothstep(lakeSurfaceH - 2, lakeSurfaceH + 10, h));
      const targetLakeFloorH = lakeSurfaceH - 4 * lakeWeight;
      h += (targetLakeFloorH - h) * lakeDepthBlend * 0.85;
      const isCraterLake = lakeWeight > 0.35 && h <= lakeSurfaceH;

      const rimWallMask = clamp(rimPeak * 1.15 + innerRimMask, 0, 1);

      heights[hRowOff + col] = h;
      if (h < minH) minH = h;
      if (h > maxH) maxH = h;
      const mCol = col - 1;
      if (mRow >= 0 && mRow < TILE_MATERIAL_SAMPLES && mCol >= 0 && mCol < TILE_MATERIAL_SAMPLES) {
        material[mRowOff + mCol] = classifyCalderaMaterial(
          ctx,
          h,
          rimWallMask,
          isCraterLake,
          isGeothermalShelf,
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
    return evalCalderaSample(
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
      const fromAbsS = floorMod(from.ts0, ctx.tilesAround0) * TILE_BASE_M + from.s;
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

/** Built-in Volcanic Caldera pluggable world generator (`'volcanic-caldera-v1'`, #2219). */
export const volcanicCalderaV1Generator: WorldGenerator = Object.freeze({
  id: 'volcanic-caldera-v1',
  label: 'Volcanic Calderas',
  summary:
    'Collapsed obsidian-basalt caldera rings, sunken turquoise crater lakes, and terraced geothermal valley shelves.',
  supportsEnds: Object.freeze(['rim', 'caps'] as const),
  heightAt: calderaHeightAt,
  materialAt: calderaMaterialAt,
  sampleCoarse: calderaSampleCoarse,
  generateTile: calderaGenerateTile,
  generateOverview: calderaGenerateOverview,
  groundFor: calderaGroundFor,
});

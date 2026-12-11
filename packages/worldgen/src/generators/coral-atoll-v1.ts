// Pluggable Coral Atoll world generator (`'coral-atoll-v1'`, #2219).
// Sunlit shallow turquoise-emerald lagoon rings (-1.5 to -6 m showcasing shallow bathymetry
// & coastal surf), curving white-sand barrier reef necklaces, palm-fringed motu islets, and
// steep cobalt outer ocean trenches.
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
import { fbm2 } from '@arcward/noise';
import {
  LOCAL_CELL0_M,
  type RingContext,
  SEA_LEVEL_M,
  TERRAIN_OCTAVES,
} from '../context/ring-context.ts';
import { overviewTexelCoords } from '../overview/overview.ts';
import { assertTileLevel, octavesForLevel } from '../terrain/layers.ts';
import { evalCoralAtollTileWasm } from './coral-atoll-wasm/runtime.ts';
import type { WorldGenerator } from './types.ts';

const INV_TILE_BASE = 1 / TILE_BASE_M;
const INV_LOCAL_CELL0 = 1 / LOCAL_CELL0_M;
const CAPSULE_NORMAL_EPS_M = 0.25;
const CAPSULE_MAX_SWEEP_STEPS = 512;

interface AtollEval {
  readonly heightM: number;
  readonly isLagoon: boolean;
  readonly isReefCrest: boolean;
}

function atollTrenchDepthM(ctx: RingContext): number {
  const r = Number.isFinite(ctx.spec.radiusM) && ctx.spec.radiusM > 0 ? ctx.spec.radiusM : 3_259.5;
  if (ctx.spec.ends === 'caps') {
    return -clamp(r * 0.022, 32, 85);
  }
  return -clamp(r * 0.00024, 180, 340);
}

function atollCellCountS(ctx: RingContext): number {
  return Math.max(5, Math.min(24, Math.round(ctx.builderPeriodS)));
}

interface AtollCellAccum {
  atollPresence: number;
  inLagoon: number;
  lagoonDeep: number;
  motuLift: number;
  centerMask: number;
}

const atollCellScratch: AtollCellAccum = {
  atollPresence: 0,
  inLagoon: 0,
  lagoonDeep: 0,
  motuLift: 0,
  centerMask: 0,
};

/**
 * Evaluates periodic 3x3 coral-atoll cells with compact support (`dist < 0.56`, well under
 * the `>= 1.36` minimum distance to non-neighbor cells) and C1 probabilistic-union blending so
 * lagoon/reef/trench transitions stay strictly continuous across `s = 0 / C` and all cell borders.
 */
function evalAtollCellsInto(
  sNorm: number,
  uNorm: number,
  cellsS: number,
  bandPhase: number,
  macroFbm: number,
  out: AtollCellAccum,
): void {
  const gx = sNorm * cellsS;
  const gy = (uNorm * 0.5 + 0.5) * 3.0;
  const ix0 = Math.floor(gx);
  const iy0 = Math.floor(gy);
  const warp = clamp(macroFbm * 0.035, -0.04, 0.04);

  let atollPresence = 0;
  let inLagoon = 0;
  let lagoonDeep = 0;
  let motuLift = 0;
  let centerMask = 0;

  for (let dyCell = -1; dyCell <= 1; dyCell++) {
    const cy = iy0 + dyCell;
    const rawDy = gy - cy;
    // Since jy ∈ [0.36, 0.64], rawDy <= -0.20 or rawDy >= 1.20 guarantees |dy| >= 0.56.
    if (rawDy <= -0.2 || rawDy >= 1.2) continue;
    for (let dxCell = -1; dxCell <= 1; dxCell++) {
      const rawCx = ix0 + dxCell;
      const rawDx = gx - rawCx;
      if (rawDx <= -0.2 || rawDx >= 1.2) continue;
      const wCx = floorMod(rawCx, cellsS);
      // Cell center jitter inside [0.36, 0.64] ensures >= 0.72 spacing & >= 1.36 non-3x3 gap.
      const jx = 0.5 + 0.14 * dsin(wCx * 2.41 + cy * 3.17 + bandPhase);
      const dx = rawDx - jx;
      if (dx >= 0.56 || dx <= -0.56) continue;
      const jy = 0.5 + 0.14 * dcos(wCx * 1.93 - cy * 2.71 + bandPhase * 0.6);
      const dy = rawDy - jy;
      if (dy >= 0.56 || dy <= -0.56) continue;

      const dist = dhypot(dx, dy);
      const reefRadius = 0.27 + 0.04 * dsin(wCx * 1.61 + cy * 2.09);
      const rWarped = dist + warp;
      const outerMask = 1 - smoothstep(reefRadius + 0.03, reefRadius + 0.16, rWarped);
      if (outerMask <= 0) continue;

      const cellInLagoon = 1 - smoothstep(reefRadius - 0.08, reefRadius - 0.015, rWarped);
      const cellLagoonDeep = outerMask * (1 - smoothstep(0.0, reefRadius * 0.78, rWarped));
      const reefBand = 1 - smoothstep(0.0, 0.075, Math.abs(rWarped - reefRadius));
      const passAngle = dx / Math.max(dist, 1e-4);
      const passCut = smoothstep(0.84, 0.96, Math.abs(passAngle));
      const cellMotu = outerMask * reefBand * (1 - passCut * 0.82);
      const cellCenter = outerMask * (1 - smoothstep(0.0, 0.07, rWarped));

      atollPresence += outerMask - atollPresence * outerMask;
      inLagoon += cellInLagoon - inLagoon * cellInLagoon;
      lagoonDeep += cellLagoonDeep - lagoonDeep * cellLagoonDeep;
      motuLift += cellMotu - motuLift * cellMotu;
      centerMask += cellCenter - centerMask * cellCenter;
    }
  }

  out.atollPresence = atollPresence;
  out.inLagoon = inLagoon;
  out.lagoonDeep = lagoonDeep;
  out.motuLift = motuLift;
  out.centerMask = centerMask;
}

function evalAtollSample(
  ctx: RingContext,
  sWrapM: number,
  sNorm: number,
  uM: number,
  uNorm: number,
  octaves: number,
): AtollEval {
  const trenchDepth = atollTrenchDepthM(ctx);
  const cellsS = atollCellCountS(ctx);
  const isCyl = ctx.spec.ends === 'caps';

  // 1. Macro atoll necklace & turquoise lagoon rings (exact C wrap).
  const macroX = sNorm * ctx.builderPeriodS;
  const macroY = uNorm * 3.0;
  const macroFbm = fbm2(ctx.builderSeed, macroX, macroY, ctx.builderOctaves);

  evalAtollCellsInto(sNorm, uNorm, cellsS, ctx.builderBandPhase, macroFbm, atollCellScratch);
  const { atollPresence, inLagoon, lagoonDeep, motuLift, centerMask } = atollCellScratch;

  // Subtle local sandbar ripples & low vegetated motu dunes.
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
    detailH = fbm2(ctx.fbmSeed, lx, ly, localOct) * (isCyl ? 4.5 : 8.0);
  }

  // Lagoon floor: -1.8 m near inner sandy shoals to -5.6 m at center (prime turquoise bathymetry!).
  const lagoonDepth = -1.8 - 3.8 * lagoonDeep + detailH * 0.12;
  // Motu barrier islets: +2 m to +18 m (+34 m on occasional central volcanic remnant seamount).
  const motuPeak = (isCyl ? 12 : 22) * (0.55 + 0.45 * clamp(macroFbm + 0.5, 0, 1));
  // Smooth C1 central seamount blend (no vertical step cliff at macroFbm === 0.18).
  const centerIslet = centerMask * smoothstep(0.12, 0.28, macroFbm) * (isCyl ? 26 : 48);

  const reefAndLagoon =
    lagoonDepth * (1 - motuLift) + (motuPeak + detailH * 0.45) * motuLift + centerIslet;
  // Single C1 blend from barrier reef/lagoon to outer cobalt ocean trench (no jump at outerDrop === 0.99).
  let heightM = reefAndLagoon * atollPresence + (trenchDepth + detailH * 1.3) * (1 - atollPresence);

  // Gentle end-cap / rim coastal terrace rise at |uNorm| > 0.90 on cylinders so caps stay grounded.
  const absU = Math.abs(uNorm);
  if (isCyl && absU > 0.9) {
    heightM += smoothstep(0.9, 1.0, absU) * clamp(ctx.spec.radiusM * 0.025, 35, 140);
  }

  const isLagoon = inLagoon > 0.45 && heightM <= SEA_LEVEL_M && heightM >= -8;
  const isReefCrest = motuLift > 0.35 && heightM > SEA_LEVEL_M;
  return { heightM, isLagoon, isReefCrest };
}

function classifyAtollMaterial(
  ctx: RingContext,
  heightM: number,
  isReefCrest: boolean,
): MaterialId {
  const ids = ctx.materialIds;
  if (heightM <= SEA_LEVEL_M) return ids.water;
  if (heightM < 5.5 || (isReefCrest && heightM < 8.5)) return ids.sand;
  if (heightM > 32) return ids.rock;
  return ids.grass;
}

function atollHeightAt(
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
  return evalAtollSample(ctx, sWrapM, sNorm, safeU, uNorm, octaves).heightM;
}

function atollMaterialAt(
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
  const sample = evalAtollSample(ctx, sWrapM, sNorm, safeU, uNorm, TERRAIN_OCTAVES);
  const h = heightM !== undefined && Number.isFinite(heightM) ? heightM : sample.heightM;
  return classifyAtollMaterial(ctx, h, sample.isReefCrest);
}

function atollSampleCoarse(ctx: RingContext, sNorm: number, uNorm: number): CoarseSample {
  const safeS = Number.isFinite(sNorm) ? floorMod(sNorm, 1) : 0;
  const safeU = Number.isFinite(uNorm) ? clamp(uNorm, -1, 1) : 0;
  const sWrapM = safeS * ctx.spec.circumferenceM;
  const uM = safeU * ctx.halfWidthM;
  const sample = evalAtollSample(ctx, sWrapM, safeS, uM, safeU, 3);
  const material = classifyAtollMaterial(ctx, sample.heightM, sample.isReefCrest);
  const water = sample.heightM <= SEA_LEVEL_M;
  const mat = ctx.materialsById[material];
  const baseRgb = mat ? mat.baseColorRGB : ([0.86, 0.82, 0.7] as const);
  const albedo: readonly [number, number, number] = sample.isLagoon
    ? [0.1, 0.56, 0.62]
    : water
      ? [0.02, 0.11, 0.28]
      : [clamp(baseRgb[0], 0, 1), clamp(baseRgb[1], 0, 1), clamp(baseRgb[2], 0, 1)];
  return { heightM: sample.heightM, albedo, water, material };
}

const colSNorm = new Float64Array(TILE_HEIGHT_SAMPLES);
const colMacroX = new Float64Array(TILE_HEIGHT_SAMPLES);
const colLx = new Float64Array(TILE_HEIGHT_SAMPLES);

function atollGenerateTile(ctx: RingContext, key: TileKey): TileData {
  const { level, ts, tu } = key;
  assertTileLevel(level);
  if (!Number.isSafeInteger(ts) || !Number.isSafeInteger(tu)) {
    throw new RangeError(`coral-atoll-v1: tile coordinates (${ts}, ${tu}) must be safe integers`);
  }
  const step = 1 << level;
  const octaves = octavesForLevel(level);
  const safeOct = Math.max(0, Math.min(TERRAIN_OCTAVES, Math.floor(octaves)));
  const wrappedTs = ctx.tilesAround0 % step === 0 ? floorMod(ts, ctx.tilesAround0 / step) : ts;
  const baseSM = wrappedTs * step * TILE_BASE_M;
  const baseUM = tu * step * TILE_BASE_M;

  const trenchDepth = atollTrenchDepthM(ctx);
  const cellsS = atollCellCountS(ctx);

  const wasmTile = evalCoralAtollTileWasm(ctx, step, wrappedTs, tu, safeOct, trenchDepth, cellsS);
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

  const c = ctx.spec.circumferenceM;
  const invC = 1 / c;
  const isCyl = ctx.spec.ends === 'caps';
  const detailAmp = isCyl ? 4.5 : 8.0;
  const motuScale = isCyl ? 12 : 22;
  const centerScale = isCyl ? 26 : 48;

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
    const absU = Math.abs(uNorm);
    const macroY = uNorm * 3.0;
    const ly = uM * INV_LOCAL_CELL0;
    const capLift =
      isCyl && absU > 0.9
        ? smoothstep(0.9, 1.0, absU) * clamp(ctx.spec.radiusM * 0.025, 35, 140)
        : 0;

    const hRowOff = row * TILE_HEIGHT_SAMPLES;
    const mRow = row - 1;
    const mRowOff = mRow * TILE_MATERIAL_SAMPLES;

    for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
      const sNorm = colSNorm[col] as number;
      const macroFbm = fbm2(ctx.builderSeed, colMacroX[col] as number, macroY, ctx.builderOctaves);
      evalAtollCellsInto(sNorm, uNorm, cellsS, ctx.builderBandPhase, macroFbm, atollCellScratch);
      const { atollPresence, lagoonDeep, motuLift, centerMask } = atollCellScratch;

      let detailH = 0;
      if (localOct) {
        detailH = fbm2(ctx.fbmSeed, colLx[col] as number, ly, localOct) * detailAmp;
      }

      const lagoonDepth = -1.8 - 3.8 * lagoonDeep + detailH * 0.12;
      const motuPeak = motuScale * (0.55 + 0.45 * clamp(macroFbm + 0.5, 0, 1));
      const centerIslet = centerMask * smoothstep(0.12, 0.28, macroFbm) * centerScale;

      const reefAndLagoon =
        lagoonDepth * (1 - motuLift) + (motuPeak + detailH * 0.45) * motuLift + centerIslet;
      const h =
        reefAndLagoon * atollPresence +
        (trenchDepth + detailH * 1.3) * (1 - atollPresence) +
        capLift;

      const isReefCrest = motuLift > 0.35 && h > SEA_LEVEL_M;
      heights[hRowOff + col] = h;
      if (h < minH) minH = h;
      if (h > maxH) maxH = h;
      const mCol = col - 1;
      if (mRow >= 0 && mRow < TILE_MATERIAL_SAMPLES && mCol >= 0 && mCol < TILE_MATERIAL_SAMPLES) {
        material[mRowOff + mCol] = classifyAtollMaterial(ctx, h, isReefCrest);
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

function atollGenerateOverview(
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
      const sample = atollSampleCoarse(ctx, sNorm, uNorm);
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

function atollGroundFor(ctx: RingContext): Ground {
  const C = ctx.spec.circumferenceM;
  const halfW = ctx.halfWidthM;
  const evalAtAbs = (sAbsM: number, uM: number): number => {
    const sWrapM = floorMod(sAbsM, C);
    return evalAtollSample(
      ctx,
      sWrapM,
      sWrapM / C,
      uM,
      clamp(uM * ctx.invHalfWidthM, -1, 1),
      TERRAIN_OCTAVES,
    ).heightM;
  };
  const sampleAt = (ts0: number, s: number, u: number): number =>
    atollHeightAt(ctx, ts0, s, clamp(u, -halfW, halfW), TERRAIN_OCTAVES);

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

/** Built-in Coral Atoll pluggable world generator (`'coral-atoll-v1'`, #2219). */
export const coralAtollV1Generator: WorldGenerator = Object.freeze({
  id: 'coral-atoll-v1',
  label: 'Coral Atolls',
  summary:
    'Sunlit shallow turquoise lagoon rings, curving white-sand barrier reef necklaces, and steep cobalt outer ocean trenches.',
  supportsEnds: Object.freeze(['rim', 'caps'] as const),
  heightAt: atollHeightAt,
  materialAt: atollMaterialAt,
  sampleCoarse: atollSampleCoarse,
  generateTile: atollGenerateTile,
  generateOverview: atollGenerateOverview,
  groundFor: atollGroundFor,
});

// Pluggable Alpine Fjords world generator (`'alpine-fjord-v1'`, #2219).
// Steep glaciated U-shaped coastal fjords, deep sapphire sea-inlets cutting far inland,
// snow-capped cirque peaks, and elevated hanging glacial lakes.
// Pure deterministic math via @arcward/detmath + @arcward/noise (zero Math.sin/cos/exp/pow).
// Seam-free across s = 0 / C and scale-aware across both open rings (`ends: 'rim'`) and
// closed O'Neill cylinders (`ends: 'caps'`).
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
import { evalAlpineFjordTileWasm } from './alpine-fjord-wasm/runtime.ts';
import type { WorldGenerator } from './types.ts';

const TWO_PI = 2 * Math.PI;
const INV_TILE_BASE = 1 / TILE_BASE_M;
const INV_LOCAL_CELL0 = 1 / LOCAL_CELL0_M;
const END_CAP_FOOTHILL_START = 0.86;
const CAPSULE_NORMAL_EPS_M = 0.25;
const CAPSULE_MAX_SWEEP_STEPS = 512;

interface FjordEval {
  readonly heightM: number;
  readonly wallFactor: number;
  readonly isHangingTarn: boolean;
}

function fjordAmplitudeM(ctx: RingContext): number {
  const r = Number.isFinite(ctx.spec.radiusM) && ctx.spec.radiusM > 0 ? ctx.spec.radiusM : 3_259.5;
  if (ctx.spec.ends === 'caps') {
    // Keep cylinder peaks bounded <= 12% of radius so cirque spires never threaten the spin axis.
    return clamp(r * 0.042, 75, 310);
  }
  return clamp(r * 0.00078, 680, 1_450);
}

function fjordEdgeLiftM(ctx: RingContext, uNorm: number, amp: number): number {
  const absU = Math.abs(uNorm);
  if (ctx.spec.ends === 'caps') {
    if (absU <= END_CAP_FOOTHILL_START) return 0;
    const t = smoothstep(END_CAP_FOOTHILL_START, 1.0, absU);
    return t * clamp(ctx.spec.radiusM * 0.04, 65, 280);
  }
  // Open-ring coastal shelf tapering cleanly toward the rim foothills.
  if (absU <= 0.88) return 0;
  return smoothstep(0.88, 1.0, absU) * amp * 0.35;
}

function fjordInletCount(ctx: RingContext): number {
  const base = Math.max(4, Math.min(24, Math.round(ctx.builderPeriodS * 0.75)));
  return base;
}

function evalFjordSample(
  ctx: RingContext,
  sWrapM: number,
  sNorm: number,
  uM: number,
  uNorm: number,
  octaves: number,
): FjordEval {
  const amp = fjordAmplitudeM(ctx);
  const inlets = fjordInletCount(ctx);

  // 1. Macro glaciated massif & sinuous fjord corridor network (exact C periodicity).
  const macroX = sNorm * ctx.builderPeriodS;
  const macroY = uNorm * 3.2;
  const macroFbm = fbm2(ctx.builderSeed, macroX, macroY, ctx.builderOctaves);

  // Sinuous primary & secondary fjord trenches cutting deep inland from central sea sound.
  const warp = 0.36 * dsin(uNorm * TWO_PI * 1.5 + ctx.builderBandPhase) + 0.28 * macroFbm;
  const inletPhase = floorMod(sNorm * inlets + warp, 1);
  const distFromCenter = Math.abs(inletPhase - 0.5) * 2; // 0 = fjord centerline, 1 = massif ridge

  // Main coastal sea sound along one flank + branching glacial arms cutting across width.
  const soundWave = 0.14 * dsin(sNorm * TWO_PI * 3 + ctx.builderBandPhase);
  const inMainSound = 1 - smoothstep(0.08, 0.26, Math.abs(uNorm - soundWave));
  const armReach = 1 - smoothstep(0.68, 0.94, Math.abs(uNorm));
  const inletHalfWidth = 0.24 + 0.12 * clamp(ctx.spec.oceanFraction, 0, 1);
  const uNormTrough = clamp(distFromCenter / inletHalfWidth, 0, 1);
  // Algebraic U-shaped glacial trough: flat deep floor rising via steep parabolic cliffs.
  const u2 = uNormTrough * uNormTrough;
  const u4 = u2 * u2;
  const fjordCut = (1 - u4) * armReach;
  const combinedCut = Math.max(fjordCut, inMainSound * 0.92);

  // Wall steepness indicator peaks right along the glacially carved cliff shoulder.
  const wallFactor = clamp(
    smoothstep(0.25, 0.92, uNormTrough) * (1 - smoothstep(0.92, 1.0, uNormTrough)) * armReach * 1.6,
    0,
    1,
  );

  // 2. Alpine cirque massifs & arête ridges between fjord arms.
  const safeOct = Math.max(0, Math.min(TERRAIN_OCTAVES, Math.floor(octaves)));
  let detailH = 0;
  let ridgeVal = 0.4;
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
    ridgeVal = ridged2(ctx.ridgedSeed, lx, ly, localOct);
    detailH = (fbmLocal * 0.34 + (ridgeVal - 0.32) * 0.66) * amp * 0.62;
  }

  // Base elevation: deep sapphire fjord floors (-0.34 * amp) vs dramatic alpine ridges (+0.85 * amp).
  const massifBase = (0.36 + 0.42 * u4 + macroFbm * 0.34) * amp;
  const fjordDepth = -0.34 * amp;
  let heightM =
    massifBase * (1 - combinedCut) +
    fjordDepth * combinedCut +
    detailH * (0.28 + 0.72 * (1 - combinedCut)) +
    fjordEdgeLiftM(ctx, uNorm, amp);

  // 3. Elevated hanging glacial tarns tucked inside high alpine cirque bowls.
  const cirqueWave = dcos(sNorm * TWO_PI * inlets * 2 + 1.1) * dcos(uNorm * TWO_PI * 2.5);
  const tarnTrigger =
    heightM > amp * 0.34 &&
    heightM < amp * 0.52 &&
    combinedCut < 0.08 &&
    cirqueWave > 0.68 &&
    ridgeVal < 0.44;
  let isHangingTarn = false;
  if (tarnTrigger) {
    // Flatten the cirque floor into a serene perched glacial lake shelf.
    const shelfH = amp * 0.38;
    heightM = shelfH - (cirqueWave - 0.68) * 14;
    isHangingTarn = true;
  }

  return { heightM, wallFactor, isHangingTarn };
}

function classifyFjordMaterial(
  ctx: RingContext,
  heightM: number,
  wallFactor: number,
  isHangingTarn: boolean,
  uNorm: number,
): MaterialId {
  const ids = ctx.materialIds;
  if (heightM <= SEA_LEVEL_M || isHangingTarn) return ids.water;
  const amp = fjordAmplitudeM(ctx);
  if (heightM < 3.0 && wallFactor < 0.35) return ids.sand;
  const snowLine = amp * (0.56 - 0.08 * Math.abs(uNorm));
  if (heightM > snowLine && wallFactor < 0.72) return ids.snow;
  if (wallFactor > 0.38 || heightM > amp * 0.34) return ids.rock;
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
  return evalFjordSample(ctx, sWrapM, sNorm, safeU, uNorm, octaves).heightM;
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
  const sample = evalFjordSample(ctx, sWrapM, sNorm, safeU, uNorm, TERRAIN_OCTAVES);
  const h = heightM !== undefined && Number.isFinite(heightM) ? heightM : sample.heightM;
  return classifyFjordMaterial(ctx, h, sample.wallFactor, sample.isHangingTarn, uNorm);
}

function fjordSampleCoarse(ctx: RingContext, sNorm: number, uNorm: number): CoarseSample {
  const safeS = Number.isFinite(sNorm) ? floorMod(sNorm, 1) : 0;
  const safeU = Number.isFinite(uNorm) ? clamp(uNorm, -1, 1) : 0;
  const sWrapM = safeS * ctx.spec.circumferenceM;
  const uM = safeU * ctx.halfWidthM;
  const sample = evalFjordSample(ctx, sWrapM, safeS, uM, safeU, 3);
  const material = classifyFjordMaterial(
    ctx,
    sample.heightM,
    sample.wallFactor,
    sample.isHangingTarn,
    safeU,
  );
  const water = sample.heightM <= SEA_LEVEL_M || sample.isHangingTarn;
  const mat = ctx.materialsById[material];
  const baseRgb = mat ? mat.baseColorRGB : ([0.24, 0.38, 0.26] as const);
  const albedo: readonly [number, number, number] = sample.isHangingTarn
    ? [0.12, 0.42, 0.56]
    : water
      ? [0.04, 0.16, 0.34]
      : [clamp(baseRgb[0], 0, 1), clamp(baseRgb[1], 0, 1), clamp(baseRgb[2], 0, 1)];
  return { heightM: sample.heightM, albedo, water, material };
}

const colSWrap = new Float64Array(TILE_HEIGHT_SAMPLES);
const colSNorm = new Float64Array(TILE_HEIGHT_SAMPLES);
const colMacroX = new Float64Array(TILE_HEIGHT_SAMPLES);
const colLx = new Float64Array(TILE_HEIGHT_SAMPLES);
const colSoundWave = new Float64Array(TILE_HEIGHT_SAMPLES);
const colCirqueCosS = new Float64Array(TILE_HEIGHT_SAMPLES);

function fjordGenerateTile(ctx: RingContext, key: TileKey): TileData {
  const { level, ts, tu } = key;
  assertTileLevel(level);
  if (!Number.isSafeInteger(ts) || !Number.isSafeInteger(tu)) {
    throw new RangeError(`alpine-fjord-v1: tile coordinates (${ts}, ${tu}) must be safe integers`);
  }
  const step = 1 << level;
  const octaves = octavesForLevel(level);
  const safeOct = Math.max(0, Math.min(TERRAIN_OCTAVES, Math.floor(octaves)));
  const wrappedTs = ctx.tilesAround0 % step === 0 ? floorMod(ts, ctx.tilesAround0 / step) : ts;
  const amp = fjordAmplitudeM(ctx);
  const inlets = fjordInletCount(ctx);
  const inletHalfWidth = 0.24 + 0.12 * clamp(ctx.spec.oceanFraction, 0, 1);
  const invInletHalfWidth = 1 / inletHalfWidth;

  const wasmTile = evalAlpineFjordTileWasm(
    ctx,
    step,
    wrappedTs,
    tu,
    safeOct,
    amp,
    inlets,
    invInletHalfWidth,
    fjordEdgeLiftM,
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

  const baseSM = wrappedTs * step * TILE_BASE_M;
  const baseUM = tu * step * TILE_BASE_M;
  const c = ctx.spec.circumferenceM;
  const invC = 1 / c;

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
    colSWrap[col] = sWrapM;
    colSNorm[col] = sNorm;
    colMacroX[col] = sNorm * ctx.builderPeriodS;
    colLx[col] = sWrapM * INV_LOCAL_CELL0;
    colSoundWave[col] = 0.14 * dsin(sNorm * TWO_PI * 3 + ctx.builderBandPhase);
    colCirqueCosS[col] = dcos(sNorm * TWO_PI * inlets * 2 + 1.1);
  }

  const heights = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
  const material = new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES);
  let minH = Number.POSITIVE_INFINITY;
  let maxH = Number.NEGATIVE_INFINITY;
  const fjordDepth = -0.34 * amp;

  for (let row = 0; row < TILE_HEIGHT_SAMPLES; row++) {
    const uM = baseUM + (row - 1) * step;
    const uNorm = clamp(uM * ctx.invHalfWidthM, -1, 1);
    const macroY = uNorm * 3.2;
    const ly = uM * INV_LOCAL_CELL0;
    const rowWarp = 0.36 * dsin(uNorm * TWO_PI * 1.5 + ctx.builderBandPhase);
    const armReach = 1 - smoothstep(0.68, 0.94, Math.abs(uNorm));
    const edgeLift = fjordEdgeLiftM(ctx, uNorm, amp);
    const cirqueCosU = dcos(uNorm * TWO_PI * 2.5);

    const hRowOff = row * TILE_HEIGHT_SAMPLES;
    const mRow = row - 1;
    const mRowOff = mRow * TILE_MATERIAL_SAMPLES;

    for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
      const sNorm = colSNorm[col] as number;
      const macroFbm = fbm2(ctx.builderSeed, colMacroX[col] as number, macroY, ctx.builderOctaves);
      const inletPhase = floorMod(sNorm * inlets + rowWarp + 0.28 * macroFbm, 1);
      const distFromCenter = Math.abs(inletPhase - 0.5) * 2;
      const inMainSound =
        1 - smoothstep(0.08, 0.26, Math.abs(uNorm - (colSoundWave[col] as number)));
      const uNormTrough = clamp(distFromCenter * invInletHalfWidth, 0, 1);
      const u2 = uNormTrough * uNormTrough;
      const u4 = u2 * u2;
      const fjordCut = (1 - u4) * armReach;
      const combinedCut = Math.max(fjordCut, inMainSound * 0.92);
      const wallFactor = clamp(
        smoothstep(0.25, 0.92, uNormTrough) *
          (1 - smoothstep(0.92, 1.0, uNormTrough)) *
          armReach *
          1.6,
        0,
        1,
      );

      let detailH = 0;
      let ridgeVal = 0.4;
      if (localOct) {
        const lx = colLx[col] as number;
        const fbmLocal = fbm2(ctx.fbmSeed, lx, ly, localOct);
        ridgeVal = ridged2(ctx.ridgedSeed, lx, ly, localOct);
        detailH = (fbmLocal * 0.34 + (ridgeVal - 0.32) * 0.66) * amp * 0.62;
      }

      const massifBase = (0.36 + 0.42 * u4 + macroFbm * 0.34) * amp;
      let h =
        massifBase * (1 - combinedCut) +
        fjordDepth * combinedCut +
        detailH * (0.28 + 0.72 * (1 - combinedCut)) +
        edgeLift;

      const cirqueWave = (colCirqueCosS[col] as number) * cirqueCosU;
      let isHangingTarn = false;
      if (
        h > amp * 0.34 &&
        h < amp * 0.52 &&
        combinedCut < 0.08 &&
        cirqueWave > 0.68 &&
        ridgeVal < 0.44
      ) {
        h = amp * 0.38 - (cirqueWave - 0.68) * 14;
        isHangingTarn = true;
      }

      heights[hRowOff + col] = h;
      if (h < minH) minH = h;
      if (h > maxH) maxH = h;
      const mCol = col - 1;
      if (mRow >= 0 && mRow < TILE_MATERIAL_SAMPLES && mCol >= 0 && mCol < TILE_MATERIAL_SAMPLES) {
        material[mRowOff + mCol] = classifyFjordMaterial(ctx, h, wallFactor, isHangingTarn, uNorm);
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
    return evalFjordSample(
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

/** Built-in Alpine Fjords pluggable world generator (`'alpine-fjord-v1'`, #2219). */
export const alpineFjordV1Generator: WorldGenerator = Object.freeze({
  id: 'alpine-fjord-v1',
  label: 'Alpine Fjords',
  summary:
    'Steep glaciated U-shaped coastal fjords, deep sapphire sea-inlets, snow-capped cirque peaks, and elevated hanging glacial tarns.',
  supportsEnds: Object.freeze(['rim', 'caps'] as const),
  heightAt: fjordHeightAt,
  materialAt: fjordMaterialAt,
  sampleCoarse: fjordSampleCoarse,
  generateTile: fjordGenerateTile,
  generateOverview: fjordGenerateOverview,
  groundFor: fjordGroundFor,
});

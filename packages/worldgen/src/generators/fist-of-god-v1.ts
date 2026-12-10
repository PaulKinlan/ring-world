// Pluggable Fist-of-God world generator (`'fist-of-god-v1'`, #2219).
// Inspired by Larry Niven's iconic Ringworld underside-meteor impact mountain:
// - An enormous terraced impact caldera ring wall surrounding a dramatic central
//   stratospheric spire punching skyward from the Ringworld floor;
// - Six radiating glacial meltwater canyons carving through the terraced caldera wall
//   into stepped alluvial river deltas and deep coastal seas;
// - Sweeping flanking spill-mountain ridges rising toward the Ringworld rims / cylinder caps.
//
// Pure deterministic math via @arcward/detmath + @arcward/noise (zero Math.sin/cos/exp/pow,
// zero Math.random, zero Date.now). Exact C-periodic seam continuity across s = 0 / C for
// BOTH even and odd `builderPeriodS`, exact coarse-LOD non-power-of-two wrapping, and
// scale-aware relief across both open rings (`ends: 'rim'`) and closed O'Neill cylinders (`ends: 'caps'`).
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
import { evalFistOfGodTileWasm } from './fist-of-god-wasm/runtime.ts';
import type { WorldGenerator } from './types.ts';

const TWO_PI = 2 * Math.PI;
const INV_TWO_PI = 1 / TWO_PI;
const INV_TILE_BASE = 1 / TILE_BASE_M;
const INV_LOCAL_CELL0 = 1 / LOCAL_CELL0_M;
const CALDERA_TERRACE_STEPS = 5;
const INV_CALDERA_TERRACE_STEPS = 1 / CALDERA_TERRACE_STEPS;
const CAPSULE_NORMAL_EPS_M = 0.25;
const CAPSULE_MAX_SWEEP_STEPS = 512;

interface FistEval {
  readonly heightM: number;
  readonly terraceRiser: number;
  readonly canyonWall: number;
  readonly isGlacialWater: boolean;
  readonly isSummitScar: boolean;
}

function fistAmplitudeM(ctx: RingContext): number {
  const r = Number.isFinite(ctx.spec.radiusM) && ctx.spec.radiusM > 0 ? ctx.spec.radiusM : 3_259.5;
  if (ctx.spec.ends === 'caps') {
    // Keep stratospheric spire <= ~16% of cylinder radius so peaks stay safely clear of spin axis.
    return clamp(r * 0.048, 80, 320);
  }
  return clamp(r * 0.0011, 1_100, 2_400);
}

/** Integer number of Fist-of-God impact sectors around the ring (strictly integer >= 2). */
function fistImpactCount(ctx: RingContext): number {
  const p = Number.isFinite(ctx.builderPeriodS) ? ctx.builderPeriodS : 8;
  return Math.max(2, Math.min(10, Math.floor(Math.max(2, p) * 0.5)));
}

/** Integer harmonic for sweeping flanking spill-mountain ridges along rims / caps. */
function fistSpillHarmonic(impactCount: number): number {
  return Math.max(3, impactCount * 2);
}

function evalFistCore(
  ctx: RingContext,
  amp: number,
  impactCount: number,
  spillHarm: number,
  rotC: number,
  rotS: number,
  sNorm: number,
  uNorm: number,
  dx: number,
  macroFbm: number,
  detailFbm: number,
  ridgeVal: number,
  hasDetail: boolean,
): FistEval {
  const absU = Math.abs(uNorm);
  const dy = uNorm * 1.48;
  const r = dhypot(dx, dy);

  // Smooth organic radial warp strictly zero at spire center (r=0) and beyond cell edge (r>=0.94).
  const warpEnv = smoothstep(0.05, 0.22, r) * (1 - smoothstep(0.76, 0.94, r));
  const rWarp = Math.max(0, r + macroFbm * 0.055 * warpEnv);

  // Branch-cut-free 6-fold Chebyshev angular basis from unit vector (dx/r, dy/r).
  let canyonWave = 0;
  let fluteWave = 0;
  if (r > 1e-4 && r < 0.95) {
    const invR = 1 / r;
    const cx = dx * invR;
    const cy = dy * invR;
    const c3 = cx * (4 * cx * cx - 3);
    const s3 = cy * (3 - 4 * cy * cy);
    const c6 = 2 * c3 * c3 - 1;
    const s6 = 2 * s3 * c3;
    const c6Rot = c6 * rotC - s6 * rotS;
    const s6Rot = s6 * rotC + c6 * rotS;
    fluteWave = 0.5 + 0.5 * c6Rot;
    const twist = 0.28 * r + 0.22 * macroFbm;
    canyonWave = c6Rot * dcos(twist) - s6Rot * dsin(twist);
  }

  // 1. Central stratospheric spire (sharp inverted meteor-puncture cone with fluted glacial ribs).
  const spireBase = 1 - smoothstep(0.0, 0.26, rWarp);
  const spireSharp = spireBase * spireBase * (0.45 + 0.55 * spireBase);
  const fluteEnv = smoothstep(0.02, 0.14, rWarp) * (1 - smoothstep(0.18, 0.28, rWarp));
  const spireH = amp * (1.38 * spireSharp + 0.14 * fluteWave * fluteEnv);

  // 2. Enormous terraced impact caldera ring wall surrounding the central spire (rWarp ~ 0.45).
  const ringDist = Math.abs(rWarp - 0.45);
  const rawRing = 1 - smoothstep(0.03, 0.22, ringDist);
  const wallScaled = rawRing * CALDERA_TERRACE_STEPS;
  const wallStep = Math.floor(wallScaled);
  const wallFrac = wallScaled - wallStep;
  const wallTerraced = (wallStep + smoothstep(0.68, 0.94, wallFrac)) * INV_CALDERA_TERRACE_STEPS;
  const terraceRiser = clamp(
    smoothstep(0.64, 0.8, wallFrac) *
      (1 - smoothstep(0.9, 0.98, wallFrac)) *
      smoothstep(0.08, 0.22, rawRing),
    0,
    1,
  );
  const calderaWallH = amp * 0.72 * wallTerraced;

  // Annular glacial moat tucked between the central spire and inner caldera wall (rWarp ~ 0.27).
  const moatMask = 1 - smoothstep(0.02, 0.095, Math.abs(rWarp - 0.27));

  // 3. Six radiating glacial meltwater canyons & stepped outer alluvial river deltas.
  const canyonRadialEnv = smoothstep(0.14, 0.24, r) * (1 - smoothstep(0.76, 0.92, r));
  const canyonCore = smoothstep(0.74, 0.96, canyonWave) * canyonRadialEnv;
  const canyonWall = clamp(
    smoothstep(0.56, 0.78, canyonWave) * (1 - smoothstep(0.86, 0.98, canyonWave)) * canyonRadialEnv,
    0,
    1,
  );

  // Stepped alluvial river delta fans spreading where canyons meet the coastal apron (0.54..0.88).
  const deltaEnv =
    smoothstep(0.36, 0.86, canyonWave) *
    smoothstep(0.54, 0.66, rWarp) *
    (1 - smoothstep(0.74, 0.88, rWarp));
  const deltaScaled = deltaEnv * 3;
  const deltaStep = Math.floor(deltaScaled);
  const deltaTerraced = (deltaStep + smoothstep(0.65, 0.92, deltaScaled - deltaStep)) * (1 / 3);

  // 4. Deep coastal ocean bathymetry outside the impact apron + flanking spill-mountain ridges.
  const oceanBias = clamp(ctx.spec.oceanFraction, 0.15, 0.85);
  const impactApron = 1 - smoothstep(0.52, 0.76, rWarp);
  const seaFloorBase = -(0.28 + 0.14 * (oceanBias - 0.35)) * amp;
  const apronLandBase = amp * (0.14 + 0.08 * macroFbm);
  const baseTerrainH =
    seaFloorBase * (1 - impactApron) +
    apronLandBase * impactApron +
    macroFbm * amp * 0.16 * (0.55 + 0.45 * (1 - impactApron));

  // Sweeping flanking Spill Mountains rising cleanly along rims (open ring) or end-caps (cylinder).
  const isCylinder = ctx.spec.ends === 'caps';
  const flankStart = isCylinder ? 0.74 : 0.65;
  const flankEnv = smoothstep(flankStart, 0.98, absU);
  const spillWave =
    0.5 + 0.5 * dsin(sNorm * TWO_PI * spillHarm + absU * 5.0 + ctx.builderBandPhase);
  const spillScale = isCylinder ? 0.52 : 0.82;
  const spillMountainH =
    flankEnv * amp * spillScale * (0.48 + 0.34 * spillWave + 0.18 * (macroFbm * 0.5 + 0.5));

  // Combine impact landforms, carve meltwater canyons, and build stepped river deltas.
  const positiveImpactH = spireH + calderaWallH;
  const canyonCarveDepth = canyonCore * (positiveImpactH * 0.82 + amp * 0.14);
  const moatCarve = moatMask * amp * 0.16 * (1 - spireSharp);
  const deltaLift = deltaTerraced * amp * 0.22 * (1 - canyonCore * 0.85);

  const detailScale = hasDetail ? (detailFbm * 0.34 + (ridgeVal - 0.34) * 0.66) * amp * 0.34 : 0;
  const detailWeight =
    (0.22 + 0.78 * clamp(impactApron + flankEnv + spireBase, 0, 1)) * (1 - canyonCore * 0.55);

  let heightM =
    baseTerrainH +
    positiveImpactH -
    canyonCarveDepth -
    moatCarve +
    deltaLift +
    spillMountainH +
    detailScale * detailWeight;

  // High-altitude glacial meltwater tarn floor in the annular moat & upper canyon channel.
  // Strictly C1-smooth blends (zero boolean height steps anywhere in the moat or canyons).
  const tarnMoatW = smoothstep(0.5, 0.85, moatMask);
  const tarnCanyonW = 1 - smoothstep(0.15, 0.35, canyonCore);
  const tarnRidgeW = 1 - smoothstep(0.45, 0.62, ridgeVal);
  const tarnElevW =
    smoothstep(amp * 0.02, amp * 0.08, heightM) * (1 - smoothstep(amp * 0.22, amp * 0.32, heightM));
  const tarnBlend = tarnMoatW * tarnCanyonW * tarnRidgeW * tarnElevW;
  if (tarnBlend > 0) {
    const tarnFloorH = amp * 0.09 - tarnMoatW * 8;
    const tarnTargetH = Math.min(heightM, tarnFloorH);
    heightM = heightM * (1 - tarnBlend) + tarnTargetH * tarnBlend;
  }

  const riverCoreW = smoothstep(0.68, 0.92, canyonCore);
  const riverRadW = smoothstep(0.24, 0.3, rWarp) * (1 - smoothstep(0.72, 0.8, rWarp));
  const riverElevW = smoothstep(-2, 6, heightM) * (1 - smoothstep(amp * 0.14, amp * 0.22, heightM));
  const riverBlend = riverCoreW * riverRadW * riverElevW * (1 - tarnBlend);
  if (riverBlend > 0) {
    const riverTargetH = Math.max(SEA_LEVEL_M - 4, heightM - amp * 0.06);
    heightM = heightM * (1 - riverBlend) + riverTargetH * riverBlend;
  }
  const isGlacialWater = tarnBlend > 0.55 || riverBlend > 0.45;

  // Keep closed O'Neill cylinder elevations strictly bounded well below spin axis.
  if (isCylinder) {
    const capCeiling = clamp(ctx.spec.radiusM * 0.18, 120, 560);
    if (heightM > capCeiling) {
      heightM = capCeiling;
    }
  }

  // Subtle exposed Ringworld foundation scar right at the stratospheric Fist-of-God impact summit.
  const isSummitScar = rWarp < 0.048 && heightM > amp * 0.95 && impactCount >= 2;

  return {
    heightM,
    terraceRiser,
    canyonWall,
    isGlacialWater,
    isSummitScar,
  };
}

function evalFistSample(
  ctx: RingContext,
  sWrapM: number,
  sNorm: number,
  uM: number,
  uNorm: number,
  octaves: number,
): FistEval {
  const amp = fistAmplitudeM(ctx);
  const impactCount = fistImpactCount(ctx);
  const spillHarm = fistSpillHarmonic(impactCount);
  const phaseShift = floorMod(ctx.builderBandPhase * INV_TWO_PI, 1);
  const cellPhaseS = floorMod(sNorm * impactCount + phaseShift, 1);
  const dx = (cellPhaseS - 0.5) * 2;
  const rotC = dcos(ctx.builderBandPhase);
  const rotS = dsin(ctx.builderBandPhase);

  const macroX = sNorm * ctx.builderPeriodS;
  const macroY = uNorm * 3.0;
  const macroFbm = fbm2(ctx.builderSeed, macroX, macroY, ctx.builderOctaves);

  const safeOct = Math.max(0, Math.min(TERRAIN_OCTAVES, Math.floor(octaves)));
  let detailFbm = 0;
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
    detailFbm = fbm2(ctx.fbmSeed, lx, ly, localOct);
    ridgeVal = ridged2(ctx.ridgedSeed, lx, ly, localOct);
  }

  return evalFistCore(
    ctx,
    amp,
    impactCount,
    spillHarm,
    rotC,
    rotS,
    sNorm,
    uNorm,
    dx,
    macroFbm,
    detailFbm,
    ridgeVal,
    safeOct > 0,
  );
}

function classifyFistMaterial(
  ctx: RingContext,
  sample: FistEval,
  heightM: number,
  uNorm: number,
): MaterialId {
  const ids = ctx.materialIds;
  if (heightM <= SEA_LEVEL_M || sample.isGlacialWater) return ids.water;
  if (sample.isSummitScar) return ids.foundation;
  const amp = fistAmplitudeM(ctx);
  if (heightM < 7.5 && sample.terraceRiser < 0.3 && sample.canyonWall < 0.3) return ids.sand;
  const snowLine = amp * (0.58 - 0.06 * Math.abs(uNorm));
  if (heightM > snowLine && sample.canyonWall < 0.68 && sample.terraceRiser < 0.65) {
    return ids.snow;
  }
  if (sample.terraceRiser > 0.28 || sample.canyonWall > 0.32 || heightM > amp * 0.38) {
    return ids.rock;
  }
  return ids.grass;
}

function fistHeightAt(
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
  return evalFistSample(ctx, sWrapM, sNorm, safeU, uNorm, octaves).heightM;
}

function fistMaterialAt(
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
  const sample = evalFistSample(ctx, sWrapM, sNorm, safeU, uNorm, TERRAIN_OCTAVES);
  const h = heightM !== undefined && Number.isFinite(heightM) ? heightM : sample.heightM;
  return classifyFistMaterial(ctx, sample, h, uNorm);
}

function fistSampleCoarse(ctx: RingContext, sNorm: number, uNorm: number): CoarseSample {
  const safeS = Number.isFinite(sNorm) ? floorMod(sNorm, 1) : 0;
  const safeU = Number.isFinite(uNorm) ? clamp(uNorm, -1, 1) : 0;
  const sWrapM = safeS * ctx.spec.circumferenceM;
  const uM = safeU * ctx.halfWidthM;
  const sample = evalFistSample(ctx, sWrapM, safeS, uM, safeU, 3);
  const material = classifyFistMaterial(ctx, sample, sample.heightM, safeU);
  const water = sample.heightM <= SEA_LEVEL_M || sample.isGlacialWater;
  const mat = ctx.materialsById[material];
  const baseRgb = mat ? mat.baseColorRGB : ([0.26, 0.4, 0.25] as const);
  const albedo: readonly [number, number, number] = sample.isGlacialWater
    ? [0.1, 0.46, 0.62]
    : water
      ? [0.03, 0.14, 0.32]
      : sample.isSummitScar
        ? [0.34, 0.36, 0.42]
        : [clamp(baseRgb[0], 0, 1), clamp(baseRgb[1], 0, 1), clamp(baseRgb[2], 0, 1)];
  return { heightM: sample.heightM, albedo, water, material };
}

const colSNorm = new Float64Array(TILE_HEIGHT_SAMPLES);
const colMacroX = new Float64Array(TILE_HEIGHT_SAMPLES);
const colLx = new Float64Array(TILE_HEIGHT_SAMPLES);
const colDx = new Float64Array(TILE_HEIGHT_SAMPLES);

function fistGenerateTile(ctx: RingContext, key: TileKey): TileData {
  const { level, ts, tu } = key;
  assertTileLevel(level);
  if (!Number.isSafeInteger(ts) || !Number.isSafeInteger(tu)) {
    throw new RangeError(`fist-of-god-v1: tile coordinates (${ts}, ${tu}) must be safe integers`);
  }
  const step = 1 << level;
  const octaves = octavesForLevel(level);
  const safeOct = Math.max(0, Math.min(TERRAIN_OCTAVES, Math.floor(octaves)));

  // Exact coarse-LOD wrap: only wrap `ts` when `tilesAround0` is evenly divisible by `step`
  // (preserves partial tail tiles on compact O'Neill cylinders like islandThree: 320 at L7).
  const wrappedTs = ctx.tilesAround0 % step === 0 ? floorMod(ts, ctx.tilesAround0 / step) : ts;
  const baseSM = wrappedTs * step * TILE_BASE_M;
  const baseUM = tu * step * TILE_BASE_M;

  const c = ctx.spec.circumferenceM;
  const invC = 1 / c;
  const amp = fistAmplitudeM(ctx);
  const impactCount = fistImpactCount(ctx);
  const wasmResult = evalFistOfGodTileWasm(ctx, step, baseSM, baseUM, safeOct, amp, impactCount);
  if (wasmResult !== null) {
    return {
      key,
      ringKey: ctx.ringKey,
      heights: wasmResult.heights,
      material: wasmResult.material,
      minH: wasmResult.minH,
      maxH: wasmResult.maxH,
    };
  }
  const spillHarm = fistSpillHarmonic(impactCount);
  const phaseShift = floorMod(ctx.builderBandPhase * INV_TWO_PI, 1);
  const rotC = dcos(ctx.builderBandPhase);
  const rotS = dsin(ctx.builderBandPhase);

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
    const cellPhaseS = floorMod(sNorm * impactCount + phaseShift, 1);
    colDx[col] = (cellPhaseS - 0.5) * 2;
  }

  const heights = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
  const material = new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES);
  let minH = Number.POSITIVE_INFINITY;
  let maxH = Number.NEGATIVE_INFINITY;

  for (let row = 0; row < TILE_HEIGHT_SAMPLES; row++) {
    const uM = baseUM + (row - 1) * step;
    const uNorm = clamp(uM * ctx.invHalfWidthM, -1, 1);
    const macroY = uNorm * 3.0;
    const ly = uM * INV_LOCAL_CELL0;
    const hRowOff = row * TILE_HEIGHT_SAMPLES;
    const mRow = row - 1;
    const mRowOff = mRow * TILE_MATERIAL_SAMPLES;

    for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
      const sNorm = colSNorm[col] ?? 0;
      const dx = colDx[col] ?? 0;
      const macroFbm = fbm2(ctx.builderSeed, colMacroX[col] ?? 0, macroY, ctx.builderOctaves);

      let detailFbm = 0;
      let ridgeVal = 0.4;
      if (localOct) {
        const lx = colLx[col] ?? 0;
        detailFbm = fbm2(ctx.fbmSeed, lx, ly, localOct);
        ridgeVal = ridged2(ctx.ridgedSeed, lx, ly, localOct);
      }

      const sample = evalFistCore(
        ctx,
        amp,
        impactCount,
        spillHarm,
        rotC,
        rotS,
        sNorm,
        uNorm,
        dx,
        macroFbm,
        detailFbm,
        ridgeVal,
        localOct !== null,
      );

      const h = sample.heightM;
      heights[hRowOff + col] = h;
      if (h < minH) minH = h;
      if (h > maxH) maxH = h;
      const mCol = col - 1;
      if (mRow >= 0 && mRow < TILE_MATERIAL_SAMPLES && mCol >= 0 && mCol < TILE_MATERIAL_SAMPLES) {
        material[mRowOff + mCol] = classifyFistMaterial(ctx, sample, h, uNorm);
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

function fistGenerateOverview(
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
      const sample = fistSampleCoarse(ctx, sNorm, uNorm);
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

function fistGroundFor(ctx: RingContext): Ground {
  const C = ctx.spec.circumferenceM;
  const halfW = ctx.halfWidthM;
  const evalAtAbs = (sAbsM: number, uM: number): number => {
    const sWrapM = floorMod(sAbsM, C);
    return evalFistSample(
      ctx,
      sWrapM,
      sWrapM / C,
      uM,
      clamp(uM * ctx.invHalfWidthM, -1, 1),
      TERRAIN_OCTAVES,
    ).heightM;
  };
  const sampleAt = (ts0: number, s: number, u: number): number =>
    fistHeightAt(ctx, ts0, s, clamp(u, -halfW, halfW), TERRAIN_OCTAVES);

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
          const hitTs0 = Math.floor(curAbsS * INV_TILE_BASE);
          const hitPos = normalisePos(
            {
              ts0: hitTs0,
              s: curAbsS - hitTs0 * TILE_BASE_M,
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

/** Built-in Fist-of-God Ringworld impact-mountain pluggable world generator (`'fist-of-god-v1'`, #2219). */
export const fistOfGodV1Generator: WorldGenerator = Object.freeze({
  id: 'fist-of-god-v1',
  label: 'Fist of God',
  summary:
    'Monumental Ringworld meteor-impact caldera ring walls surrounding stratospheric central spires, radiating glacial meltwater canyons, stepped river deltas, deep coastal seas, and flanking spill-mountain ridges.',
  supportsEnds: Object.freeze(['rim', 'caps'] as const),
  heightAt: fistHeightAt,
  materialAt: fistMaterialAt,
  sampleCoarse: fistSampleCoarse,
  generateTile: fistGenerateTile,
  generateOverview: fistGenerateOverview,
  groundFor: fistGroundFor,
});

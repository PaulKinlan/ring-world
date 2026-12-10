// Pluggable Karst Towers world generator (`'karst-towers-v1'`, #2219).
// Guilin / Zhangjiajie-inspired limestone karst spire clusters with lush mossy crowns,
// winding emerald river channels, and sunken misty sinkholes (dolines).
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
import { evalKarstTowersTileWasm } from './karst-towers-wasm/runtime.ts';
import type { WorldGenerator } from './types.ts';

const TWO_PI = 2 * Math.PI;
const INV_TILE_BASE = 1 / TILE_BASE_M;
const INV_LOCAL_CELL0 = 1 / LOCAL_CELL0_M;
const CAPSULE_NORMAL_EPS_M = 0.25;
const CAPSULE_MAX_SWEEP_STEPS = 512;

interface KarstEval {
  readonly heightM: number;
  readonly towerMask: number;
  readonly riverMask: number;
  readonly sinkholeMask: number;
}

function karstAmplitudeM(ctx: RingContext): number {
  const r = Number.isFinite(ctx.spec.radiusM) && ctx.spec.radiusM > 0 ? ctx.spec.radiusM : 3_259.5;
  if (ctx.spec.ends === 'caps') {
    return clamp(r * 0.032, 55, 220);
  }
  return clamp(r * 0.00048, 320, 680);
}

function karstClusterPeriodS(ctx: RingContext): number {
  // Broad ~1,550 m (open) / ~950 m (cylinder) cluster period so individual limestone towers
  // have solid ~360-600 m bases across coarse CDLOD tiles without needle aliasing.
  const targetM = ctx.spec.ends === 'caps' ? 950 : 1_550;
  return Math.max(12, Math.round(ctx.spec.circumferenceM / targetM));
}

function karstRiverCountS(ctx: RingContext): number {
  return Math.max(4, Math.min(18, Math.round(ctx.builderPeriodS * 0.65)));
}

function evalKarstSample(
  ctx: RingContext,
  sWrapM: number,
  sNorm: number,
  uM: number,
  uNorm: number,
  octaves: number,
): KarstEval {
  const amp = karstAmplitudeM(ctx);
  const clusterPeriod = karstClusterPeriodS(ctx);
  const riverCount = karstRiverCountS(ctx);
  const absU = Math.abs(uNorm);

  // 1. Macro basin & valley structure.
  const macroX = sNorm * ctx.builderPeriodS;
  const macroY = uNorm * 2.2;
  const macroFbm = fbm2(ctx.builderSeed, macroX, macroY, ctx.builderOctaves);

  // 2. Winding emerald river network meandering smoothly between karst clusters.
  const mainMeander =
    0.34 * dsin(sNorm * TWO_PI * riverCount + ctx.builderBandPhase) + macroFbm * 0.22;
  const distMainRiver = Math.abs(uNorm - mainMeander);
  const mainRiverMask = 1 - smoothstep(0.035, 0.115, distMainRiver);

  const tribPhase = floorMod(
    sNorm * riverCount + 0.18 * dsin(uNorm * TWO_PI * 1.5 + ctx.builderBandPhase) + macroFbm * 0.16,
    1,
  );
  const tribDist = Math.abs(tribPhase - 0.5) * 2;
  const tribMask = (1 - smoothstep(0.04, 0.15, tribDist)) * smoothstep(0.08, 0.45, distMainRiver);
  const riverMask = Math.max(mainRiverMask, tribMask * 0.85);

  // 3. Broad limestone karst spire clusters + sunken misty sinkholes (dolines).
  const safeOct = Math.max(0, Math.min(TERRAIN_OCTAVES, Math.floor(octaves)));
  let detailH = 0;
  let towerField = 0.45;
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
    detailH = fbm2(ctx.fbmSeed, lx, ly, localOct) * amp * 0.045;
    const clusterOct = {
      octaves: 1,
      lacunarity: 2 as const,
      gain: 0.5,
      firstPeriodX: clusterPeriod,
      firstPeriodY: 0,
    };
    const kx = sNorm * clusterPeriod;
    const ky = uM * (clusterPeriod / ctx.spec.circumferenceM);
    // Blend periodic domed cosine lattice with 1-octave ridged clusters for distinct Guilin towers.
    const ridgeCluster = ridged2(ctx.ridgedSeed, kx, ky, clusterOct);
    const domeCell =
      0.5 + 0.25 * dcos(kx * TWO_PI + macroFbm * 2.1) + 0.25 * dcos(ky * TWO_PI - macroFbm * 1.9);
    towerField = ridgeCluster * 0.58 + domeCell * 0.42;
  }

  // Sunken doline sinkholes where macro lowlands & tower troughs align away from main rim edges.
  const sinkholeMask =
    smoothstep(0.32, 0.14, towerField) *
    smoothstep(0.1, -0.35, macroFbm) *
    (1 - smoothstep(0.74, 0.94, absU)) *
    (1 - riverMask);

  // Stepped karst limestone pillar profile: steep sculpted flanks with rounded mossy crowns.
  const clusterEnvelope = smoothstep(-0.32, 0.38, macroFbm) * (1 - riverMask * 0.94);
  const rawTower = smoothstep(0.42, 0.88, towerField) * (0.45 + 0.55 * clusterEnvelope);
  // Dome cap easing keeps tower tops rounded and natural rather than razor points.
  const towerMask = rawTower * (1.28 - 0.28 * rawTower);
  const towerH = towerMask * amp * 0.62;

  const valleyFloorH =
    (0.045 + 0.04 * (macroFbm * 0.5 + 0.5) + 0.06 * smoothstep(0.75, 0.98, absU)) * amp + detailH;
  const riverBedH = -clamp(amp * 0.025, 5.5, 13.5) + detailH * 0.15;
  const sinkholeFloorH = -clamp(amp * 0.02, 4.0, 9.5);

  const landH = valleyFloorH + towerH;
  const withSinkhole = landH * (1 - sinkholeMask) + sinkholeFloorH * sinkholeMask;
  const heightM = withSinkhole * (1 - riverMask) + riverBedH * riverMask;

  return { heightM, towerMask, riverMask, sinkholeMask };
}

function classifyKarstMaterial(
  ctx: RingContext,
  heightM: number,
  towerMask: number,
  riverMask: number,
): MaterialId {
  const ids = ctx.materialIds;
  if (heightM <= SEA_LEVEL_M) return ids.water;
  if (riverMask > 0.22 && heightM < 2.6) return ids.sand;
  // Pale limestone cliffs along steep karst tower flanks; emerald moss/foliage on valley floor & crowns.
  if (towerMask > 0.18 && towerMask < 0.78) return ids.rock;
  return ids.grass;
}

function karstHeightAt(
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
  return evalKarstSample(ctx, sWrapM, sNorm, safeU, uNorm, octaves).heightM;
}

function karstMaterialAt(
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
  const sample = evalKarstSample(ctx, sWrapM, sNorm, safeU, uNorm, TERRAIN_OCTAVES);
  const h = heightM !== undefined && Number.isFinite(heightM) ? heightM : sample.heightM;
  return classifyKarstMaterial(ctx, h, sample.towerMask, sample.riverMask);
}

function karstSampleCoarse(ctx: RingContext, sNorm: number, uNorm: number): CoarseSample {
  const safeS = Number.isFinite(sNorm) ? floorMod(sNorm, 1) : 0;
  const safeU = Number.isFinite(uNorm) ? clamp(uNorm, -1, 1) : 0;
  const sWrapM = safeS * ctx.spec.circumferenceM;
  const uM = safeU * ctx.halfWidthM;
  const sample = evalKarstSample(ctx, sWrapM, safeS, uM, safeU, 3);
  const material = classifyKarstMaterial(ctx, sample.heightM, sample.towerMask, sample.riverMask);
  const water = sample.heightM <= SEA_LEVEL_M;
  const mat = ctx.materialsById[material];
  const baseRgb = mat ? mat.baseColorRGB : ([0.24, 0.44, 0.28] as const);
  const albedo: readonly [number, number, number] = water
    ? [0.06, 0.34, 0.32]
    : material === ctx.materialIds.rock
      ? [0.56, 0.58, 0.56]
      : [clamp(baseRgb[0], 0, 1), clamp(baseRgb[1], 0, 1), clamp(baseRgb[2], 0, 1)];
  return { heightM: sample.heightM, albedo, water, material };
}

const colSNorm = new Float64Array(TILE_HEIGHT_SAMPLES);
const colMacroX = new Float64Array(TILE_HEIGHT_SAMPLES);
const colLx = new Float64Array(TILE_HEIGHT_SAMPLES);
const colKx = new Float64Array(TILE_HEIGHT_SAMPLES);
const colMainMeanderSin = new Float64Array(TILE_HEIGHT_SAMPLES);

function karstGenerateTile(ctx: RingContext, key: TileKey): TileData {
  const { level, ts, tu } = key;
  assertTileLevel(level);
  if (!Number.isSafeInteger(ts) || !Number.isSafeInteger(tu)) {
    throw new RangeError(`karst-towers-v1: tile coordinates (${ts}, ${tu}) must be safe integers`);
  }
  const step = 1 << level;
  const octaves = octavesForLevel(level);
  const safeOct = Math.max(0, Math.min(TERRAIN_OCTAVES, Math.floor(octaves)));
  // Exact coarse-LOD wrap: only wrap `ts` when `tilesAround0` is evenly divisible by `step`
  // so non-PoT cylinders (e.g. islandThree tilesAround0 = 320 at level 7, step = 128) do not alias ts = 2 onto ts = 0.
  const wrappedTs = ctx.tilesAround0 % step === 0 ? floorMod(ts, ctx.tilesAround0 / step) : ts;
  const baseSM = wrappedTs * step * TILE_BASE_M;
  const baseUM = tu * step * TILE_BASE_M;

  const c = ctx.spec.circumferenceM;
  const invC = 1 / c;
  const amp = karstAmplitudeM(ctx);
  const clusterPeriod = karstClusterPeriodS(ctx);
  const clusterScaleU = clusterPeriod * invC;
  const riverCount = karstRiverCountS(ctx);
  const sinkholeFloorH = -clamp(amp * 0.02, 4.0, 9.5);
  const riverBedBase = -clamp(amp * 0.025, 5.5, 13.5);

  const wasmTile = evalKarstTowersTileWasm(
    ctx,
    step,
    wrappedTs,
    tu,
    safeOct,
    amp,
    clusterPeriod,
    riverCount,
    sinkholeFloorH,
    riverBedBase,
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
  const clusterOct =
    safeOct > 0
      ? {
          octaves: 1,
          lacunarity: 2 as const,
          gain: 0.5,
          firstPeriodX: clusterPeriod,
          firstPeriodY: 0,
        }
      : null;

  for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
    const sWrapM = floorMod(baseSM + (col - 1) * step, c);
    const sNorm = sWrapM * invC;
    colSNorm[col] = sNorm;
    colMacroX[col] = sNorm * ctx.builderPeriodS;
    colLx[col] = sWrapM * INV_LOCAL_CELL0;
    colKx[col] = sNorm * clusterPeriod;
    colMainMeanderSin[col] = 0.34 * dsin(sNorm * TWO_PI * riverCount + ctx.builderBandPhase);
  }

  const heights = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
  const material = new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES);
  let minH = Number.POSITIVE_INFINITY;
  let maxH = Number.NEGATIVE_INFINITY;

  for (let row = 0; row < TILE_HEIGHT_SAMPLES; row++) {
    const uM = baseUM + (row - 1) * step;
    const uNorm = clamp(uM * ctx.invHalfWidthM, -1, 1);
    const absU = Math.abs(uNorm);
    const macroY = uNorm * 2.2;
    const ly = uM * INV_LOCAL_CELL0;
    const ky = uM * clusterScaleU;
    const rowTribWarp = 0.18 * dsin(uNorm * TWO_PI * 1.5 + ctx.builderBandPhase);
    const rowEdgeFade = 1 - smoothstep(0.74, 0.94, absU);
    const rowRimLift = 0.06 * smoothstep(0.75, 0.98, absU);

    const hRowOff = row * TILE_HEIGHT_SAMPLES;
    const mRow = row - 1;
    const mRowOff = mRow * TILE_MATERIAL_SAMPLES;

    for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
      const sNorm = colSNorm[col] as number;
      const macroFbm = fbm2(ctx.builderSeed, colMacroX[col] as number, macroY, ctx.builderOctaves);

      const mainMeander = (colMainMeanderSin[col] as number) + macroFbm * 0.22;
      const distMainRiver = Math.abs(uNorm - mainMeander);
      const mainRiverMask = 1 - smoothstep(0.035, 0.115, distMainRiver);

      const tribPhase = floorMod(sNorm * riverCount + rowTribWarp + macroFbm * 0.16, 1);
      const tribDist = Math.abs(tribPhase - 0.5) * 2;
      const tribMask =
        (1 - smoothstep(0.04, 0.15, tribDist)) * smoothstep(0.08, 0.45, distMainRiver);
      const riverMask = Math.max(mainRiverMask, tribMask * 0.85);

      let detailH = 0;
      let towerField = 0.45;
      if (localOct && clusterOct) {
        detailH = fbm2(ctx.fbmSeed, colLx[col] as number, ly, localOct) * amp * 0.045;
        const kx = colKx[col] as number;
        const ridgeCluster = ridged2(ctx.ridgedSeed, kx, ky, clusterOct);
        const domeCell =
          0.5 +
          0.25 * dcos(kx * TWO_PI + macroFbm * 2.1) +
          0.25 * dcos(ky * TWO_PI - macroFbm * 1.9);
        towerField = ridgeCluster * 0.58 + domeCell * 0.42;
      }

      const sinkholeMask =
        smoothstep(0.32, 0.14, towerField) *
        smoothstep(0.1, -0.35, macroFbm) *
        rowEdgeFade *
        (1 - riverMask);

      const clusterEnvelope = smoothstep(-0.32, 0.38, macroFbm) * (1 - riverMask * 0.94);
      const rawTower = smoothstep(0.42, 0.88, towerField) * (0.45 + 0.55 * clusterEnvelope);
      const towerMask = rawTower * (1.28 - 0.28 * rawTower);
      const towerH = towerMask * amp * 0.62;

      const valleyFloorH = (0.045 + 0.04 * (macroFbm * 0.5 + 0.5) + rowRimLift) * amp + detailH;
      const riverBedH = riverBedBase + detailH * 0.15;

      const landH = valleyFloorH + towerH;
      const withSinkhole = landH * (1 - sinkholeMask) + sinkholeFloorH * sinkholeMask;
      const h = withSinkhole * (1 - riverMask) + riverBedH * riverMask;

      heights[hRowOff + col] = h;
      if (h < minH) minH = h;
      if (h > maxH) maxH = h;
      const mCol = col - 1;
      if (mRow >= 0 && mRow < TILE_MATERIAL_SAMPLES && mCol >= 0 && mCol < TILE_MATERIAL_SAMPLES) {
        material[mRowOff + mCol] = classifyKarstMaterial(ctx, h, towerMask, riverMask);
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

function karstGenerateOverview(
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
      const sample = karstSampleCoarse(ctx, sNorm, uNorm);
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

function karstGroundFor(ctx: RingContext): Ground {
  const C = ctx.spec.circumferenceM;
  const halfW = ctx.halfWidthM;
  const evalAtAbs = (sAbsM: number, uM: number): number => {
    const sWrapM = floorMod(sAbsM, C);
    return evalKarstSample(
      ctx,
      sWrapM,
      sWrapM / C,
      uM,
      clamp(uM * ctx.invHalfWidthM, -1, 1),
      TERRAIN_OCTAVES,
    ).heightM;
  };
  const sampleAt = (ts0: number, s: number, u: number): number =>
    karstHeightAt(ctx, ts0, s, clamp(u, -halfW, halfW), TERRAIN_OCTAVES);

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

/** Built-in Karst Towers pluggable world generator (`'karst-towers-v1'`, #2219). */
export const karstTowersV1Generator: WorldGenerator = Object.freeze({
  id: 'karst-towers-v1',
  label: 'Karst Towers',
  summary:
    'Guilin-inspired limestone karst spire clusters with mossy crowns, winding emerald river channels, and sunken misty sinkholes.',
  supportsEnds: Object.freeze(['rim', 'caps'] as const),
  heightAt: karstHeightAt,
  materialAt: karstMaterialAt,
  sampleCoarse: karstSampleCoarse,
  generateTile: karstGenerateTile,
  generateOverview: karstGenerateOverview,
  groundFor: karstGroundFor,
});

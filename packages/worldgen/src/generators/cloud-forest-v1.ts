// Pluggable Tepui Cloud Forest world generator (`'cloud-forest-v1'`, #2219).
// Mount Roraima towering flat-topped emerald tepui tablelands (~2,000 m open / ~1,100 m cylinder
// smooth CDLOD bases) dropping into lush misty jungle valleys, winding rivers & plunge basins.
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
import { evalCloudForestTileWasm } from './cloud-forest-wasm/runtime.ts';
import type { WorldGenerator } from './types.ts';

const TWO_PI = 2 * Math.PI;
const INV_TILE_BASE = 1 / TILE_BASE_M;
const INV_LOCAL_CELL0 = 1 / LOCAL_CELL0_M;
const CAPSULE_NORMAL_EPS_M = 0.25;
const CAPSULE_MAX_SWEEP_STEPS = 512;

interface TepuiEval {
  readonly heightM: number;
  readonly talusMask: number;
  readonly plateauMask: number;
  readonly riverMask: number;
}

function tepuiAmplitudeM(ctx: RingContext): number {
  const r = Number.isFinite(ctx.spec.radiusM) && ctx.spec.radiusM > 0 ? ctx.spec.radiusM : 3_259.5;
  if (ctx.spec.ends === 'caps') {
    return clamp(r * 0.032, 55, 195);
  }
  return clamp(r * 0.00046, 300, 620);
}

function tepuiCellPeriodS(ctx: RingContext): number {
  // Strictly even integer broad tepui tableland wavelength (~2,000 m open / ~1,100 m cylinder)
  // so towering emerald plateaus maintain broad, needle-free CDLOD shoulders (< 2.0 at L3).
  const targetM = ctx.spec.ends === 'caps' ? 1_100 : 2_000;
  return Math.max(10, Math.round(ctx.spec.circumferenceM / (targetM * 2)) * 2);
}

function riverPeriodS(ctx: RingContext): number {
  // Strictly even integer so both primary and half-harmonic river meanders wrap cleanly at s = 0 / C.
  return Math.max(4, Math.min(20, Math.round(ctx.builderPeriodS * 0.4) * 2));
}

function evalTepuiSample(
  ctx: RingContext,
  sWrapM: number,
  sNorm: number,
  uM: number,
  uNorm: number,
  octaves: number,
): TepuiEval {
  const amp = tepuiAmplitudeM(ctx);
  const tepuiPeriod = tepuiCellPeriodS(ctx);
  const riverCount = riverPeriodS(ctx);
  const absU = Math.abs(uNorm);

  // 1. Macro rainforest basin & rim foothills.
  const macroX = sNorm * ctx.builderPeriodS;
  const macroY = uNorm * 2.1;
  const macroFbm = fbm2(ctx.builderSeed, macroX, macroY, ctx.builderOctaves);

  // 2. Winding emerald jungle river & circular waterfall plunge basins.
  const riverPhase = sNorm * TWO_PI * riverCount + ctx.builderBandPhase;
  const riverCenterU = 0.42 * dsin(riverPhase) + 0.18 * dcos(riverPhase * 0.5) + macroFbm * 0.22;
  const riverDist = Math.abs(uNorm - riverCenterU);
  const riverMask = 1 - smoothstep(0.025, 0.105, riverDist);

  const plungeWave = dsin(riverPhase * 0.5 + 1.1) * dcos(uNorm * 5.0 + macroFbm * 1.8);
  const plungeMask =
    (1 - smoothstep(0.055, 0.19, riverDist)) *
    smoothstep(0.32, 0.72, plungeWave) *
    (1 - smoothstep(0.68, 0.92, absU));

  // 3. Broad flat-topped emerald tepui tablelands & misty jungle valleys.
  const safeOct = Math.max(0, Math.min(TERRAIN_OCTAVES, Math.floor(octaves)));
  let canopyReliefH = 0;
  let tepuiField = 0.38;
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
    canopyReliefH = fbm2(ctx.fbmSeed, lx, ly, localOct) * amp * 0.028;

    const tepuiOct = {
      octaves: 1,
      lacunarity: 2 as const,
      gain: 0.5,
      firstPeriodX: tepuiPeriod,
      firstPeriodY: 0,
    };
    const tx = sNorm * tepuiPeriod;
    const ty = uM * (tepuiPeriod / ctx.spec.circumferenceM);
    const broadFbm = fbm2((ctx.builderSeed + 173) >>> 0, tx, ty, tepuiOct) * 0.5 + 0.5;
    const broadRidge = ridged2(ctx.ridgedSeed, tx, ty, tepuiOct);
    tepuiField = broadFbm * 0.65 + broadRidge * 0.35;
  }

  const notInRiver = 1 - Math.max(riverMask, plungeMask * 0.85) * 0.94;
  const talusMask = smoothstep(0.38, 0.66, tepuiField) * notInRiver;
  const plateauMask = smoothstep(0.62, 0.88, tepuiField) * notInRiver;
  const tepuiH = (talusMask * 0.32 + plateauMask * 0.44) * amp;

  const valleyFloorH =
    (0.038 + 0.042 * (macroFbm * 0.5 + 0.5) + 0.085 * smoothstep(0.76, 0.98, absU)) * amp +
    canopyReliefH;
  const riverBedH = -clamp(amp * 0.014, 2.5, 6.5);
  const plungeBedH = -clamp(amp * 0.022, 4.5, 10.5);

  const dryLandH = valleyFloorH + tepuiH;
  const riverCarve = Math.max(riverMask, plungeMask);
  const waterBedH = riverBedH * (1 - plungeMask) + plungeBedH * plungeMask;
  const heightM = dryLandH * (1 - riverCarve) + waterBedH * riverCarve;

  return { heightM, talusMask, plateauMask, riverMask };
}

function classifyTepuiMaterial(
  ctx: RingContext,
  heightM: number,
  talusMask: number,
  plateauMask: number,
  riverMask: number,
): MaterialId {
  const ids = ctx.materialIds;
  if (heightM <= SEA_LEVEL_M) return ids.water;
  if (riverMask > 0.18 && heightM < 3.5) return ids.sand;
  // Sheer wet sandstone escarpment cliffs rising to the flat emerald tepui crown.
  if (talusMask > 0.24 && plateauMask < 0.72) return ids.rock;
  // Lush rainforest valley floor & mossy emerald tepui tabletop.
  return ids.grass;
}

function tepuiHeightAt(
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
  return evalTepuiSample(ctx, sWrapM, sNorm, safeU, uNorm, octaves).heightM;
}

function tepuiMaterialAt(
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
  const sample = evalTepuiSample(ctx, sWrapM, sNorm, safeU, uNorm, TERRAIN_OCTAVES);
  const h = heightM !== undefined && Number.isFinite(heightM) ? heightM : sample.heightM;
  return classifyTepuiMaterial(ctx, h, sample.talusMask, sample.plateauMask, sample.riverMask);
}

function tepuiSampleCoarse(ctx: RingContext, sNorm: number, uNorm: number): CoarseSample {
  const safeS = Number.isFinite(sNorm) ? floorMod(sNorm, 1) : 0;
  const safeU = Number.isFinite(uNorm) ? clamp(uNorm, -1, 1) : 0;
  const sWrapM = safeS * ctx.spec.circumferenceM;
  const uM = safeU * ctx.halfWidthM;
  const sample = evalTepuiSample(ctx, sWrapM, safeS, uM, safeU, 3);
  const material = classifyTepuiMaterial(
    ctx,
    sample.heightM,
    sample.talusMask,
    sample.plateauMask,
    sample.riverMask,
  );
  const water = sample.heightM <= SEA_LEVEL_M;
  const albedo: readonly [number, number, number] = water
    ? [0.06, 0.36, 0.34]
    : material === ctx.materialIds.rock
      ? [0.38, 0.34, 0.31]
      : material === ctx.materialIds.sand
        ? [0.68, 0.62, 0.46]
        : sample.plateauMask >= 0.72
          ? [0.18, 0.48, 0.22]
          : [0.12, 0.4, 0.16];
  return { heightM: sample.heightM, albedo, water, material };
}

const colMacroX = new Float64Array(TILE_HEIGHT_SAMPLES);
const colLx = new Float64Array(TILE_HEIGHT_SAMPLES);
const colTx = new Float64Array(TILE_HEIGHT_SAMPLES);
const colRiverWave = new Float64Array(TILE_HEIGHT_SAMPLES);
const colPlungeSin = new Float64Array(TILE_HEIGHT_SAMPLES);

function tepuiGenerateTile(ctx: RingContext, key: TileKey): TileData {
  const { level, ts, tu } = key;
  assertTileLevel(level);
  if (!Number.isSafeInteger(ts) || !Number.isSafeInteger(tu)) {
    throw new RangeError(`cloud-forest-v1: tile coordinates (${ts}, ${tu}) must be safe integers`);
  }
  const step = 1 << level;
  const octaves = octavesForLevel(level);
  const safeOct = Math.max(0, Math.min(TERRAIN_OCTAVES, Math.floor(octaves)));
  // Exact coarse-LOD wrap: only wrap `ts` when `tilesAround0` is evenly divisible by `step`
  // so non-PoT rings (e.g. islandThree tilesAround0 = 320 at level 7, step = 128) do not alias ts = 2 onto ts = 0.
  const wrappedTs = ctx.tilesAround0 % step === 0 ? floorMod(ts, ctx.tilesAround0 / step) : ts;
  const baseSM = wrappedTs * step * TILE_BASE_M;
  const baseUM = tu * step * TILE_BASE_M;

  const c = ctx.spec.circumferenceM;
  const invC = 1 / c;
  const amp = tepuiAmplitudeM(ctx);
  const tepuiPeriod = tepuiCellPeriodS(ctx);
  const tepuiScaleU = tepuiPeriod * invC;
  const riverCount = riverPeriodS(ctx);
  const wasmResult = evalCloudForestTileWasm(
    ctx,
    step,
    baseSM,
    baseUM,
    safeOct,
    amp,
    tepuiPeriod,
    riverCount,
  );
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
  const riverBedH = -clamp(amp * 0.014, 2.5, 6.5);
  const plungeBedH = -clamp(amp * 0.022, 4.5, 10.5);
  const tepuiFbmSeed = (ctx.builderSeed + 173) >>> 0;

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
  const tepuiOct =
    safeOct > 0
      ? {
          octaves: 1,
          lacunarity: 2 as const,
          gain: 0.5,
          firstPeriodX: tepuiPeriod,
          firstPeriodY: 0,
        }
      : null;

  for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
    const sWrapM = floorMod(baseSM + (col - 1) * step, c);
    const sNorm = sWrapM * invC;
    const riverPhase = sNorm * TWO_PI * riverCount + ctx.builderBandPhase;
    colMacroX[col] = sNorm * ctx.builderPeriodS;
    colLx[col] = sWrapM * INV_LOCAL_CELL0;
    colTx[col] = sNorm * tepuiPeriod;
    colRiverWave[col] = 0.42 * dsin(riverPhase) + 0.18 * dcos(riverPhase * 0.5);
    colPlungeSin[col] = dsin(riverPhase * 0.5 + 1.1);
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
    const ty = uM * tepuiScaleU;
    const rowRimLift = 0.085 * smoothstep(0.76, 0.98, absU);
    const rowPlungeEdge = 1 - smoothstep(0.68, 0.92, absU);
    const rowPlungeU = uNorm * 5.0;

    const hRowOff = row * TILE_HEIGHT_SAMPLES;
    const mRow = row - 1;
    const mRowOff = mRow * TILE_MATERIAL_SAMPLES;

    for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
      const macroFbm = fbm2(ctx.builderSeed, colMacroX[col] as number, macroY, ctx.builderOctaves);
      const riverCenterU = (colRiverWave[col] as number) + macroFbm * 0.22;
      const riverDist = Math.abs(uNorm - riverCenterU);
      const riverMask = 1 - smoothstep(0.025, 0.105, riverDist);

      const plungeWave = (colPlungeSin[col] as number) * dcos(rowPlungeU + macroFbm * 1.8);
      const plungeMask =
        (1 - smoothstep(0.055, 0.19, riverDist)) *
        smoothstep(0.32, 0.72, plungeWave) *
        rowPlungeEdge;

      let canopyReliefH = 0;
      let tepuiField = 0.38;
      if (localOct && tepuiOct) {
        canopyReliefH = fbm2(ctx.fbmSeed, colLx[col] as number, ly, localOct) * amp * 0.028;
        const tx = colTx[col] as number;
        const broadFbm = fbm2(tepuiFbmSeed, tx, ty, tepuiOct) * 0.5 + 0.5;
        const broadRidge = ridged2(ctx.ridgedSeed, tx, ty, tepuiOct);
        tepuiField = broadFbm * 0.65 + broadRidge * 0.35;
      }

      const notInRiver = 1 - Math.max(riverMask, plungeMask * 0.85) * 0.94;
      const talusMask = smoothstep(0.38, 0.66, tepuiField) * notInRiver;
      const plateauMask = smoothstep(0.62, 0.88, tepuiField) * notInRiver;
      const tepuiH = (talusMask * 0.32 + plateauMask * 0.44) * amp;

      const valleyFloorH =
        (0.038 + 0.042 * (macroFbm * 0.5 + 0.5) + rowRimLift) * amp + canopyReliefH;
      const dryLandH = valleyFloorH + tepuiH;
      const riverCarve = Math.max(riverMask, plungeMask);
      const waterBedH = riverBedH * (1 - plungeMask) + plungeBedH * plungeMask;
      const h = dryLandH * (1 - riverCarve) + waterBedH * riverCarve;

      heights[hRowOff + col] = h;
      if (h < minH) minH = h;
      if (h > maxH) maxH = h;
      const mCol = col - 1;
      if (mRow >= 0 && mRow < TILE_MATERIAL_SAMPLES && mCol >= 0 && mCol < TILE_MATERIAL_SAMPLES) {
        material[mRowOff + mCol] = classifyTepuiMaterial(ctx, h, talusMask, plateauMask, riverMask);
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

function tepuiGenerateOverview(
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
      const sample = tepuiSampleCoarse(ctx, sNorm, uNorm);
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

function tepuiGroundFor(ctx: RingContext): Ground {
  const C = ctx.spec.circumferenceM;
  const halfW = ctx.halfWidthM;
  const evalAtAbs = (sAbsM: number, uM: number): number => {
    const sWrapM = floorMod(sAbsM, C);
    return evalTepuiSample(
      ctx,
      sWrapM,
      sWrapM / C,
      uM,
      clamp(uM * ctx.invHalfWidthM, -1, 1),
      TERRAIN_OCTAVES,
    ).heightM;
  };
  const sampleAt = (ts0: number, s: number, u: number): number =>
    tepuiHeightAt(ctx, ts0, s, clamp(u, -halfW, halfW), TERRAIN_OCTAVES);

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

/** Built-in Tepui Cloud Forest pluggable world generator (`'cloud-forest-v1'`, #2219). */
export const cloudForestV1Generator: WorldGenerator = Object.freeze({
  id: 'cloud-forest-v1',
  label: 'Tepui Cloud Forest',
  summary:
    'Mount Roraima towering flat-topped emerald tepui tablelands dropping into misty jungle valleys, winding rivers, and waterfall plunge basins.',
  supportsEnds: Object.freeze(['rim', 'caps'] as const),
  heightAt: tepuiHeightAt,
  materialAt: tepuiMaterialAt,
  sampleCoarse: tepuiSampleCoarse,
  generateTile: tepuiGenerateTile,
  generateOverview: tepuiGenerateOverview,
  groundFor: tepuiGroundFor,
});

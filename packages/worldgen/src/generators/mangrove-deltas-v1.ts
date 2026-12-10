// Pluggable Tidal Mangrove Deltas world generator (`'mangrove-deltas-v1'`, #2219).
// Braided estuarine river-delta islands, shallow anastomosing tidal channels, warm silty
// sandbars, lush emerald mangrove hummocks, and coastal backwater basins.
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
import { evalMangroveDeltasTileWasm } from './mangrove-deltas-wasm/runtime.ts';
import type { WorldGenerator } from './types.ts';

const TWO_PI = 2 * Math.PI;
const INV_TILE_BASE = 1 / TILE_BASE_M;
const INV_LOCAL_CELL0 = 1 / LOCAL_CELL0_M;
const CAPSULE_NORMAL_EPS_M = 0.25;
const CAPSULE_MAX_SWEEP_STEPS = 512;

interface MangroveDeltaEval {
  readonly heightM: number;
  readonly channelMask: number;
  readonly siltBarMask: number;
  readonly bluffMask: number;
  readonly amp: number;
}

function mangroveAmplitudeM(ctx: RingContext): number {
  const r = Number.isFinite(ctx.spec.radiusM) && ctx.spec.radiusM > 0 ? ctx.spec.radiusM : 3_259.5;
  if (ctx.spec.ends === 'caps') {
    return clamp(r * 0.022, 40, 145);
  }
  return clamp(r * 0.00032, 210, 420);
}

function channelCellPeriodS(ctx: RingContext): number {
  // Strictly even integer braided-channel wavelength (~1,900 m open / ~1,000 m caps)
  // keeping coarse CDLOD L3 slopes < 2.0 and L0 slopes < 2.2 with soft tidal banks.
  const targetM = ctx.spec.ends === 'caps' ? 1_000 : 1_900;
  return Math.max(10, Math.round(ctx.spec.circumferenceM / (targetM * 2)) * 2);
}

function estuaryPeriodS(ctx: RingContext): number {
  // Strictly even integer so both primary and half-harmonic estuary meanders wrap at s = 0 / C.
  return Math.max(4, Math.min(20, Math.round(ctx.builderPeriodS * 0.45) * 2));
}

function evalMangroveDeltaSample(
  ctx: RingContext,
  sWrapM: number,
  sNorm: number,
  uM: number,
  uNorm: number,
  octaves: number,
): MangroveDeltaEval {
  const amp = mangroveAmplitudeM(ctx);
  const chanPeriod = channelCellPeriodS(ctx);
  const estCount = estuaryPeriodS(ctx);
  const absU = Math.abs(uNorm);

  // 1. Macro estuarine basin & meandering main tidal river corridor.
  const macroX = sNorm * ctx.builderPeriodS;
  const macroY = uNorm * 2.0;
  const macroFbm = fbm2(ctx.builderSeed, macroX, macroY, ctx.builderOctaves);

  const estPhase = sNorm * TWO_PI * estCount + ctx.builderBandPhase;
  const mainTrunkU = 0.22 * dsin(estPhase) + 0.11 * dcos(estPhase * 0.5) + macroFbm * 0.15;
  const secondTrunkU =
    -0.24 * dcos(estPhase * 0.5 + 0.7) + 0.1 * dsin(estPhase - 0.5) - macroFbm * 0.1;

  const distTrunkA = Math.abs(uNorm - mainTrunkU);
  const distTrunkB = Math.abs(uNorm - secondTrunkU);
  const nearestTrunk = Math.min(distTrunkA, distTrunkB);
  const deltaPlainMask = 1 - smoothstep(0.58, 0.9, absU);

  // 2. Anastomosing braided tidal channels, silty sandbars & mangrove root islands.
  const safeOct = Math.max(0, Math.min(4, Math.floor(octaves)));
  let detailH = 0;
  let braidRidge = 0.45;
  let moundFbm = 0.5;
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

    const chanOct = {
      octaves: 1,
      lacunarity: 2 as const,
      gain: 0.5,
      firstPeriodX: chanPeriod,
      firstPeriodY: 0,
    };
    const cx = sNorm * chanPeriod;
    const cy = uM * (chanPeriod / ctx.spec.circumferenceM);
    braidRidge = ridged2(ctx.ridgedSeed, cx, cy, chanOct);
    moundFbm = fbm2((ctx.builderSeed + 419) >>> 0, cx, cy, chanOct) * 0.5 + 0.5;
  }

  // Primary estuary trunk + braided secondary mangrove creeks carved across the flat delta plain.
  const trunkWater = (1 - smoothstep(0.05, 0.2, nearestTrunk)) * deltaPlainMask;
  const braidCreek = smoothstep(0.62, 0.9, braidRidge) * deltaPlainMask;
  const backwaterLagoon =
    (1 - smoothstep(0.24, 0.46, moundFbm)) * smoothstep(0.14, 0.42, nearestTrunk) * deltaPlainMask;
  const channelMask = clamp(Math.max(trunkWater, braidCreek * 0.92, backwaterLagoon * 0.85), 0, 1);

  // Mangrove island hummocks sit gently above tide (2..28 m), rising to coastal bluffs near rims.
  const rimUpland = smoothstep(0.62, 0.96, absU);
  const bluffMask = rimUpland * smoothstep(0.42, 0.84, moundFbm);
  const islandH =
    (0.018 + 0.055 * smoothstep(0.25, 0.85, moundFbm) + 0.025 * (macroFbm * 0.5 + 0.5)) * amp +
    rimUpland * amp * (0.34 + 0.24 * bluffMask) +
    detailH;
  const bedH = -clamp(amp * 0.028, 4.5, 11.5) - 3.5 * trunkWater;

  const heightM = islandH * (1 - channelMask) + bedH * channelMask;
  const siltBarMask =
    smoothstep(0.16, 0.46, channelMask) *
    (1 - smoothstep(0.46, 0.72, channelMask)) *
    (1 - rimUpland);

  return { heightM, channelMask, siltBarMask, bluffMask, amp };
}

function classifyMangroveMaterial(
  ctx: RingContext,
  heightM: number,
  siltBarMask: number,
  bluffMask: number,
  amp: number,
): MaterialId {
  const ids = ctx.materialIds;
  if (heightM <= SEA_LEVEL_M) return ids.water;
  if (heightM < 5.5 && (siltBarMask > 0.16 || heightM < 2.2)) return ids.sand;
  if (bluffMask > 0.34 && heightM > amp * 0.24) return ids.rock;
  return ids.grass;
}

function mangroveHeightAt(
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
  return evalMangroveDeltaSample(ctx, sWrapM, sNorm, safeU, uNorm, octaves).heightM;
}

function mangroveMaterialAt(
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
  const sample = evalMangroveDeltaSample(ctx, sWrapM, sNorm, safeU, uNorm, TERRAIN_OCTAVES);
  const h = heightM !== undefined && Number.isFinite(heightM) ? heightM : sample.heightM;
  return classifyMangroveMaterial(ctx, h, sample.siltBarMask, sample.bluffMask, sample.amp);
}

function mangroveSampleCoarse(ctx: RingContext, sNorm: number, uNorm: number): CoarseSample {
  const safeS = Number.isFinite(sNorm) ? floorMod(sNorm, 1) : 0;
  const safeU = Number.isFinite(uNorm) ? clamp(uNorm, -1, 1) : 0;
  const sWrapM = safeS * ctx.spec.circumferenceM;
  const uM = safeU * ctx.halfWidthM;
  const sample = evalMangroveDeltaSample(ctx, sWrapM, safeS, uM, safeU, 3);
  const material = classifyMangroveMaterial(
    ctx,
    sample.heightM,
    sample.siltBarMask,
    sample.bluffMask,
    sample.amp,
  );
  const water = sample.heightM <= SEA_LEVEL_M;
  const albedo: readonly [number, number, number] = water
    ? [0.1, 0.38, 0.36]
    : material === ctx.materialIds.sand
      ? [0.76, 0.7, 0.52]
      : material === ctx.materialIds.rock
        ? [0.48, 0.46, 0.42]
        : [0.14, 0.38, 0.2];
  return { heightM: sample.heightM, albedo, water, material };
}

const colMacroX = new Float64Array(TILE_HEIGHT_SAMPLES);
const colLx = new Float64Array(TILE_HEIGHT_SAMPLES);
const colCx = new Float64Array(TILE_HEIGHT_SAMPLES);
const colMainTrunk = new Float64Array(TILE_HEIGHT_SAMPLES);
const colSecondTrunk = new Float64Array(TILE_HEIGHT_SAMPLES);

function mangroveGenerateTile(ctx: RingContext, key: TileKey): TileData {
  const { level, ts, tu } = key;
  assertTileLevel(level);
  if (!Number.isSafeInteger(ts) || !Number.isSafeInteger(tu)) {
    throw new RangeError(
      `mangrove-deltas-v1: tile coordinates (${ts}, ${tu}) must be safe integers`,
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
  const amp = mangroveAmplitudeM(ctx);
  const chanPeriod = channelCellPeriodS(ctx);
  const chanScaleU = chanPeriod * invC;
  const estCount = estuaryPeriodS(ctx);
  const baseBedH = -clamp(amp * 0.028, 4.5, 11.5);

  const wasmTile = evalMangroveDeltasTileWasm(
    ctx,
    step,
    wrappedTs,
    tu,
    safeOct,
    amp,
    chanPeriod,
    estCount,
    baseBedH,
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

  const moundSeed = (ctx.builderSeed + 419) >>> 0;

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
  const chanOct =
    safeOct > 0
      ? {
          octaves: 1,
          lacunarity: 2 as const,
          gain: 0.5,
          firstPeriodX: chanPeriod,
          firstPeriodY: 0,
        }
      : null;

  for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
    const sWrapM = floorMod(baseSM + (col - 1) * step, c);
    const sNorm = sWrapM * invC;
    const estPhase = sNorm * TWO_PI * estCount + ctx.builderBandPhase;
    colMacroX[col] = sNorm * ctx.builderPeriodS;
    colLx[col] = sWrapM * INV_LOCAL_CELL0;
    colCx[col] = sNorm * chanPeriod;
    colMainTrunk[col] = 0.22 * dsin(estPhase) + 0.11 * dcos(estPhase * 0.5);
    colSecondTrunk[col] = -0.24 * dcos(estPhase * 0.5 + 0.7) + 0.1 * dsin(estPhase - 0.5);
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
    const cy = uM * chanScaleU;
    const deltaPlainMask = 1 - smoothstep(0.58, 0.9, absU);
    const rimUpland = smoothstep(0.62, 0.96, absU);

    const hRowOff = row * TILE_HEIGHT_SAMPLES;
    const mRow = row - 1;
    const mRowOff = mRow * TILE_MATERIAL_SAMPLES;

    for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
      const macroFbm = fbm2(ctx.builderSeed, colMacroX[col] as number, macroY, ctx.builderOctaves);
      const mainTrunkU = (colMainTrunk[col] as number) + macroFbm * 0.15;
      const secondTrunkU = (colSecondTrunk[col] as number) - macroFbm * 0.1;
      const nearestTrunk = Math.min(Math.abs(uNorm - mainTrunkU), Math.abs(uNorm - secondTrunkU));

      let detailH = 0;
      let braidRidge = 0.45;
      let moundFbm = 0.5;
      if (localOct && chanOct) {
        detailH = fbm2(ctx.fbmSeed, colLx[col] as number, ly, localOct) * amp * 0.01;
        const cx = colCx[col] as number;
        braidRidge = ridged2(ctx.ridgedSeed, cx, cy, chanOct);
        moundFbm = fbm2(moundSeed, cx, cy, chanOct) * 0.5 + 0.5;
      }

      const trunkWater = (1 - smoothstep(0.05, 0.2, nearestTrunk)) * deltaPlainMask;
      const braidCreek = smoothstep(0.62, 0.9, braidRidge) * deltaPlainMask;
      const backwaterLagoon =
        (1 - smoothstep(0.24, 0.46, moundFbm)) *
        smoothstep(0.14, 0.42, nearestTrunk) *
        deltaPlainMask;
      const channelMask = clamp(
        Math.max(trunkWater, braidCreek * 0.92, backwaterLagoon * 0.85),
        0,
        1,
      );

      const bluffMask = rimUpland * smoothstep(0.42, 0.84, moundFbm);
      const islandH =
        (0.018 + 0.055 * smoothstep(0.25, 0.85, moundFbm) + 0.025 * (macroFbm * 0.5 + 0.5)) * amp +
        rimUpland * amp * (0.34 + 0.24 * bluffMask) +
        detailH;
      const bedH = baseBedH - 3.5 * trunkWater;

      const h = islandH * (1 - channelMask) + bedH * channelMask;
      const siltBarMask =
        smoothstep(0.16, 0.46, channelMask) *
        (1 - smoothstep(0.46, 0.72, channelMask)) *
        (1 - rimUpland);

      heights[hRowOff + col] = h;
      if (h < minH) minH = h;
      if (h > maxH) maxH = h;
      const mCol = col - 1;
      if (mRow >= 0 && mRow < TILE_MATERIAL_SAMPLES && mCol >= 0 && mCol < TILE_MATERIAL_SAMPLES) {
        material[mRowOff + mCol] = classifyMangroveMaterial(ctx, h, siltBarMask, bluffMask, amp);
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

function mangroveGenerateOverview(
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
      const sample = mangroveSampleCoarse(ctx, sNorm, uNorm);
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

function mangroveGroundFor(ctx: RingContext): Ground {
  const C = ctx.spec.circumferenceM;
  const halfW = ctx.halfWidthM;
  const evalAtAbs = (sAbsM: number, uM: number): number => {
    const sWrapM = floorMod(sAbsM, C);
    return evalMangroveDeltaSample(
      ctx,
      sWrapM,
      sWrapM / C,
      uM,
      clamp(uM * ctx.invHalfWidthM, -1, 1),
      TERRAIN_OCTAVES,
    ).heightM;
  };
  const sampleAt = (ts0: number, s: number, u: number): number =>
    mangroveHeightAt(ctx, ts0, s, clamp(u, -halfW, halfW), TERRAIN_OCTAVES);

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

/** Built-in Tidal Mangrove Deltas pluggable world generator (`'mangrove-deltas-v1'`, #2219). */
export const mangroveDeltasV1Generator: WorldGenerator = Object.freeze({
  id: 'mangrove-deltas-v1',
  label: 'Tidal Mangrove Deltas',
  summary:
    'Braided estuarine river-delta islands, shallow tidal channels, warm silty sandbars, lush mangrove hummocks, and coastal backwater basins.',
  supportsEnds: Object.freeze(['rim', 'caps'] as const),
  heightAt: mangroveHeightAt,
  materialAt: mangroveMaterialAt,
  sampleCoarse: mangroveSampleCoarse,
  generateTile: mangroveGenerateTile,
  generateOverview: mangroveGenerateOverview,
  groundFor: mangroveGroundFor,
});

// Pluggable Sea-Stack Headland Coast world generator (`'sea-stacks-v1'`, #2219).
// Dramatic Pacific-coast sculpted headlands, crescent sand coves, terraced coastal bluffs,
// and isolated towering offshore sea-stacks rising straight from deep turquoise coastal bays.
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
import { evalSeaStacksTileWasm } from './sea-stacks-wasm/runtime.ts';
import type { WorldGenerator } from './types.ts';

const TWO_PI = 2 * Math.PI;
const INV_TILE_BASE = 1 / TILE_BASE_M;
const INV_LOCAL_CELL0 = 1 / LOCAL_CELL0_M;
const CAPSULE_NORMAL_EPS_M = 0.25;
const CAPSULE_MAX_SWEEP_STEPS = 512;

interface SeaStacksEval {
  readonly heightM: number;
  readonly stackMask: number;
  readonly bluffMask: number;
  readonly beachMask: number;
  readonly amp: number;
}

function seaStacksAmplitudeM(ctx: RingContext): number {
  const r = Number.isFinite(ctx.spec.radiusM) && ctx.spec.radiusM > 0 ? ctx.spec.radiusM : 3_259.5;
  if (ctx.spec.ends === 'caps') {
    return clamp(r * 0.028, 48, 175);
  }
  return clamp(r * 0.00042, 260, 520);
}

function stackCellPeriodS(ctx: RingContext): number {
  // Strictly even integer broad sea-stack & headland wavelength (~2,100 m open / ~1,100 m caps)
  // keeping coarse CDLOD L3 slopes < 2.0 and L0 slopes < 2.2 with sculpted coastal shoulders.
  const targetM = ctx.spec.ends === 'caps' ? 1_100 : 2_100;
  return Math.max(10, Math.round(ctx.spec.circumferenceM / (targetM * 2)) * 2);
}

function covePeriodS(ctx: RingContext): number {
  // Strictly even integer so both primary and half-harmonic crescent coves wrap at s = 0 / C.
  return Math.max(4, Math.min(20, Math.round(ctx.builderPeriodS * 0.45) * 2));
}

function evalSeaStacksSample(
  ctx: RingContext,
  sWrapM: number,
  sNorm: number,
  uM: number,
  uNorm: number,
  octaves: number,
): SeaStacksEval {
  const amp = seaStacksAmplitudeM(ctx);
  const stackPeriod = stackCellPeriodS(ctx);
  const coveCount = covePeriodS(ctx);

  // 1. Macro coastal channel meander & crescent headland shoreline.
  const macroX = sNorm * ctx.builderPeriodS;
  const macroY = uNorm * 2.0;
  const macroFbm = fbm2(ctx.builderSeed, macroX, macroY, ctx.builderOctaves);

  const covePhase = sNorm * TWO_PI * coveCount + ctx.builderBandPhase;
  const channelCenterU = 0.16 * dsin(covePhase) + 0.09 * dcos(covePhase * 0.5) + macroFbm * 0.12;
  const coastEdgeOffset = 0.07 * dcos(covePhase * 0.5 + 0.8) + 0.05 * dsin(covePhase - 0.4);
  const distFromBay = Math.abs(uNorm - channelCenterU) - coastEdgeOffset;

  // 2. Sculpted headland bluffs, crescent sand beaches, and offshore sea-stack clusters.
  const safeOct = Math.max(0, Math.min(4, Math.floor(octaves)));
  let detailH = 0;
  let stackField = 0.35;
  let bluffField = 0.4;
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
    detailH = fbm2(ctx.fbmSeed, lx, ly, localOct) * amp * 0.013;

    const stackOct = {
      octaves: 1,
      lacunarity: 2 as const,
      gain: 0.5,
      firstPeriodX: stackPeriod,
      firstPeriodY: 0,
    };
    const sx = sNorm * stackPeriod;
    const sy = uM * (stackPeriod / ctx.spec.circumferenceM);
    const broadFbm = fbm2((ctx.builderSeed + 311) >>> 0, sx, sy, stackOct) * 0.5 + 0.5;
    const ridgeVal = ridged2(ctx.ridgedSeed, sx, sy, stackOct);
    stackField = broadFbm * 0.46 + ridgeVal * 0.54;
    bluffField = broadFbm * 0.62 + ridgeVal * 0.38;
  }

  // Bay zone (`distFromBay < 0.34`), sandy crescent cove transition (`0.28..0.44`), headland bluffs (`> 0.38`).
  const headlandMask = smoothstep(0.28, 0.54, distFromBay + macroFbm * 0.08);
  const bluffTerrace =
    smoothstep(0.38, 0.72, distFromBay) * (0.45 + 0.55 * smoothstep(0.2, 0.88, bluffField));
  const bayZone = 1 - smoothstep(0.22, 0.44, distFromBay);
  const stackMask = bayZone * smoothstep(0.58, 0.9, stackField);

  const bayBedH = -clamp(amp * 0.048, 8.0, 24.0) - 4.0 * (1 - smoothstep(0.0, 0.3, distFromBay));
  const headlandH =
    (0.05 + 0.34 * bluffTerrace + 0.22 * smoothstep(0.7, 0.98, Math.abs(uNorm))) * amp + detailH;
  const stackH = stackMask * (0.42 * amp + 14.0) + stackMask * detailH * 0.5;

  const coastH = bayBedH * (1 - headlandMask) + headlandH * headlandMask;
  const heightM = coastH + stackH;
  const beachMask =
    smoothstep(0.2, 0.36, distFromBay) *
    (1 - smoothstep(0.36, 0.52, distFromBay)) *
    (1 - stackMask);

  return { heightM, stackMask, bluffMask: bluffTerrace, beachMask, amp };
}

function classifySeaStacksMaterial(
  ctx: RingContext,
  heightM: number,
  stackMask: number,
  bluffMask: number,
  beachMask: number,
  amp: number,
): MaterialId {
  const ids = ctx.materialIds;
  if (heightM <= SEA_LEVEL_M) return ids.water;
  if (beachMask > 0.25 && heightM < 10) return ids.sand;
  if (stackMask > 0.16 || (bluffMask > 0.22 && heightM < amp * 0.24)) return ids.rock;
  return ids.grass;
}

function seaStacksHeightAt(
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
  return evalSeaStacksSample(ctx, sWrapM, sNorm, safeU, uNorm, octaves).heightM;
}

function seaStacksMaterialAt(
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
  const sample = evalSeaStacksSample(ctx, sWrapM, sNorm, safeU, uNorm, TERRAIN_OCTAVES);
  const h = heightM !== undefined && Number.isFinite(heightM) ? heightM : sample.heightM;
  return classifySeaStacksMaterial(
    ctx,
    h,
    sample.stackMask,
    sample.bluffMask,
    sample.beachMask,
    sample.amp,
  );
}

function seaStacksSampleCoarse(ctx: RingContext, sNorm: number, uNorm: number): CoarseSample {
  const safeS = Number.isFinite(sNorm) ? floorMod(sNorm, 1) : 0;
  const safeU = Number.isFinite(uNorm) ? clamp(uNorm, -1, 1) : 0;
  const sWrapM = safeS * ctx.spec.circumferenceM;
  const uM = safeU * ctx.halfWidthM;
  const sample = evalSeaStacksSample(ctx, sWrapM, safeS, uM, safeU, 3);
  const material = classifySeaStacksMaterial(
    ctx,
    sample.heightM,
    sample.stackMask,
    sample.bluffMask,
    sample.beachMask,
    sample.amp,
  );
  const water = sample.heightM <= SEA_LEVEL_M;
  const albedo: readonly [number, number, number] = water
    ? [0.09, 0.42, 0.54]
    : material === ctx.materialIds.sand
      ? [0.82, 0.74, 0.56]
      : material === ctx.materialIds.rock
        ? [0.36, 0.35, 0.34]
        : [0.22, 0.45, 0.24];
  return { heightM: sample.heightM, albedo, water, material };
}

const colMacroX = new Float64Array(TILE_HEIGHT_SAMPLES);
const colLx = new Float64Array(TILE_HEIGHT_SAMPLES);
const colSx = new Float64Array(TILE_HEIGHT_SAMPLES);
const colChannelWave = new Float64Array(TILE_HEIGHT_SAMPLES);
const colCoastOffset = new Float64Array(TILE_HEIGHT_SAMPLES);

function seaStacksGenerateTile(ctx: RingContext, key: TileKey): TileData {
  const { level, ts, tu } = key;
  assertTileLevel(level);
  if (!Number.isSafeInteger(ts) || !Number.isSafeInteger(tu)) {
    throw new RangeError(`sea-stacks-v1: tile coordinates (${ts}, ${tu}) must be safe integers`);
  }
  const step = 1 << level;
  const octaves = octavesForLevel(level);
  const safeOct = Math.max(0, Math.min(4, Math.floor(octaves)));
  const wrappedTs = ctx.tilesAround0 % step === 0 ? floorMod(ts, ctx.tilesAround0 / step) : ts;
  const baseSM = wrappedTs * step * TILE_BASE_M;
  const baseUM = tu * step * TILE_BASE_M;

  const c = ctx.spec.circumferenceM;
  const invC = 1 / c;
  const amp = seaStacksAmplitudeM(ctx);
  const stackPeriod = stackCellPeriodS(ctx);
  const stackScaleU = stackPeriod * invC;
  const coveCount = covePeriodS(ctx);
  const baseBayBedH = -clamp(amp * 0.048, 8.0, 24.0);

  const wasmTile = evalSeaStacksTileWasm(
    ctx,
    step,
    wrappedTs,
    tu,
    safeOct,
    amp,
    stackPeriod,
    coveCount,
    baseBayBedH,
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

  const stackFbmSeed = (ctx.builderSeed + 311) >>> 0;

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
  const stackOct =
    safeOct > 0
      ? {
          octaves: 1,
          lacunarity: 2 as const,
          gain: 0.5,
          firstPeriodX: stackPeriod,
          firstPeriodY: 0,
        }
      : null;

  for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
    const sWrapM = floorMod(baseSM + (col - 1) * step, c);
    const sNorm = sWrapM * invC;
    const covePhase = sNorm * TWO_PI * coveCount + ctx.builderBandPhase;
    colMacroX[col] = sNorm * ctx.builderPeriodS;
    colLx[col] = sWrapM * INV_LOCAL_CELL0;
    colSx[col] = sNorm * stackPeriod;
    colChannelWave[col] = 0.16 * dsin(covePhase) + 0.09 * dcos(covePhase * 0.5);
    colCoastOffset[col] = 0.07 * dcos(covePhase * 0.5 + 0.8) + 0.05 * dsin(covePhase - 0.4);
  }

  const heights = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
  const material = new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES);
  let minH = Number.POSITIVE_INFINITY;
  let maxH = Number.NEGATIVE_INFINITY;

  for (let row = 0; row < TILE_HEIGHT_SAMPLES; row++) {
    const uM = baseUM + (row - 1) * step;
    const uNorm = clamp(uM * ctx.invHalfWidthM, -1, 1);
    const macroY = uNorm * 2.0;
    const ly = uM * INV_LOCAL_CELL0;
    const sy = uM * stackScaleU;
    const rowRimLift = 0.22 * smoothstep(0.7, 0.98, Math.abs(uNorm));

    const hRowOff = row * TILE_HEIGHT_SAMPLES;
    const mRow = row - 1;
    const mRowOff = mRow * TILE_MATERIAL_SAMPLES;

    for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
      const macroFbm = fbm2(ctx.builderSeed, colMacroX[col] as number, macroY, ctx.builderOctaves);
      const channelCenterU = (colChannelWave[col] as number) + macroFbm * 0.12;
      const distFromBay = Math.abs(uNorm - channelCenterU) - (colCoastOffset[col] as number);

      let detailH = 0;
      let stackField = 0.35;
      let bluffField = 0.4;
      if (localOct && stackOct) {
        detailH = fbm2(ctx.fbmSeed, colLx[col] as number, ly, localOct) * amp * 0.013;
        const sx = colSx[col] as number;
        const broadFbm = fbm2(stackFbmSeed, sx, sy, stackOct) * 0.5 + 0.5;
        const ridgeVal = ridged2(ctx.ridgedSeed, sx, sy, stackOct);
        stackField = broadFbm * 0.46 + ridgeVal * 0.54;
        bluffField = broadFbm * 0.62 + ridgeVal * 0.38;
      }

      const headlandMask = smoothstep(0.28, 0.54, distFromBay + macroFbm * 0.08);
      const bluffTerrace =
        smoothstep(0.38, 0.72, distFromBay) * (0.45 + 0.55 * smoothstep(0.2, 0.88, bluffField));
      const bayZone = 1 - smoothstep(0.22, 0.44, distFromBay);
      const stackMask = bayZone * smoothstep(0.58, 0.9, stackField);

      const bayBedH = baseBayBedH - 4.0 * (1 - smoothstep(0.0, 0.3, distFromBay));
      const headlandH = (0.05 + 0.34 * bluffTerrace + rowRimLift) * amp + detailH;
      const stackH = stackMask * (0.42 * amp + 14.0) + stackMask * detailH * 0.5;

      const coastH = bayBedH * (1 - headlandMask) + headlandH * headlandMask;
      const h = coastH + stackH;
      const beachMask =
        smoothstep(0.2, 0.36, distFromBay) *
        (1 - smoothstep(0.36, 0.52, distFromBay)) *
        (1 - stackMask);

      heights[hRowOff + col] = h;
      if (h < minH) minH = h;
      if (h > maxH) maxH = h;
      const mCol = col - 1;
      if (mRow >= 0 && mRow < TILE_MATERIAL_SAMPLES && mCol >= 0 && mCol < TILE_MATERIAL_SAMPLES) {
        material[mRowOff + mCol] = classifySeaStacksMaterial(
          ctx,
          h,
          stackMask,
          bluffTerrace,
          beachMask,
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

function seaStacksGenerateOverview(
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
      const sample = seaStacksSampleCoarse(ctx, sNorm, uNorm);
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

function seaStacksGroundFor(ctx: RingContext): Ground {
  const C = ctx.spec.circumferenceM;
  const halfW = ctx.halfWidthM;
  const evalAtAbs = (sAbsM: number, uM: number): number => {
    const sWrapM = floorMod(sAbsM, C);
    return evalSeaStacksSample(
      ctx,
      sWrapM,
      sWrapM / C,
      uM,
      clamp(uM * ctx.invHalfWidthM, -1, 1),
      TERRAIN_OCTAVES,
    ).heightM;
  };
  const sampleAt = (ts0: number, s: number, u: number): number =>
    seaStacksHeightAt(ctx, ts0, s, clamp(u, -halfW, halfW), TERRAIN_OCTAVES);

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

/** Built-in Sea-Stack Headland Coast pluggable world generator (`'sea-stacks-v1'`, #2219). */
export const seaStacksV1Generator: WorldGenerator = Object.freeze({
  id: 'sea-stacks-v1',
  label: 'Sea-Stack Headland Coast',
  summary:
    'Dramatic Pacific-coast sculpted headlands, crescent sand coves, terraced coastal bluffs, and isolated towering offshore sea-stacks rising from turquoise bays.',
  supportsEnds: Object.freeze(['rim', 'caps'] as const),
  heightAt: seaStacksHeightAt,
  materialAt: seaStacksMaterialAt,
  sampleCoarse: seaStacksSampleCoarse,
  generateTile: seaStacksGenerateTile,
  generateOverview: seaStacksGenerateOverview,
  groundFor: seaStacksGroundFor,
});

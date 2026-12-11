// Pluggable Mesa Buttes world generator (`'mesa-buttes-v1'`, #2219).
// Monument-Valley stratified red-rock mesas, broad flat-topped sandstone buttes,
// winding dry arroyos, and sunken emerald desert oasis basins.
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
import { evalMesaButtesTileWasm } from './mesa-buttes-wasm/runtime.ts';
import type { WorldGenerator } from './types.ts';

const TWO_PI = 2 * Math.PI;
const INV_TILE_BASE = 1 / TILE_BASE_M;
const INV_LOCAL_CELL0 = 1 / LOCAL_CELL0_M;
const CAPSULE_NORMAL_EPS_M = 0.25;
const CAPSULE_MAX_SWEEP_STEPS = 512;

interface MesaEval {
  readonly heightM: number;
  readonly benchMask: number;
  readonly caprockMask: number;
  readonly oasisMask: number;
}

function mesaAmplitudeM(ctx: RingContext): number {
  const r = Number.isFinite(ctx.spec.radiusM) && ctx.spec.radiusM > 0 ? ctx.spec.radiusM : 3_259.5;
  if (ctx.spec.ends === 'caps') {
    return clamp(r * 0.03, 50, 190);
  }
  return clamp(r * 0.00044, 280, 580);
}

function mesaCellPeriodS(ctx: RingContext): number {
  // Strictly even integer broad mesa wavelength (~1,800 m open rings / ~1,000 m closed cylinders)
  // so flat-topped sandstone buttes span dozens of CDLOD vertices with solid talus aprons.
  const targetM = ctx.spec.ends === 'caps' ? 1_000 : 1_800;
  return Math.max(10, Math.round(ctx.spec.circumferenceM / (targetM * 2)) * 2);
}

function arroyoPeriodS(ctx: RingContext): number {
  // Strictly even integer for exact s = 0 / C continuity across primary and half-harmonic washes.
  return Math.max(4, Math.min(20, Math.round(ctx.builderPeriodS * 0.4) * 2));
}

function evalMesaSample(
  ctx: RingContext,
  sWrapM: number,
  sNorm: number,
  uM: number,
  uNorm: number,
  octaves: number,
): MesaEval {
  const amp = mesaAmplitudeM(ctx);
  const mesaPeriod = mesaCellPeriodS(ctx);
  const arroyoCount = arroyoPeriodS(ctx);
  const absU = Math.abs(uNorm);

  // 1. Macro desert basin & rim escarpment.
  const macroX = sNorm * ctx.builderPeriodS;
  const macroY = uNorm * 2.1;
  const macroFbm = fbm2(ctx.builderSeed, macroX, macroY, ctx.builderOctaves);

  // 2. Winding dry arroyo washes carving clean red-sand corridors between mesas.
  const arroyoPhase = sNorm * TWO_PI * arroyoCount + ctx.builderBandPhase;
  const washCenterU = 0.38 * dsin(arroyoPhase) + 0.2 * dcos(arroyoPhase * 0.5) + macroFbm * 0.24;
  const washDist = Math.abs(uNorm - washCenterU);
  const arroyoMask = 1 - smoothstep(0.035, 0.135, washDist);

  // 3. Broad stratified red-rock mesas & flat-topped sandstone buttes.
  const safeOct = Math.max(0, Math.min(TERRAIN_OCTAVES, Math.floor(octaves)));
  let desertRippleH = 0;
  let mesaField = 0.4;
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
    desertRippleH = fbm2(ctx.fbmSeed, lx, ly, localOct) * amp * 0.032;

    const mesaOct = {
      octaves: 1,
      lacunarity: 2 as const,
      gain: 0.5,
      firstPeriodX: mesaPeriod,
      firstPeriodY: 0,
    };
    const mx = sNorm * mesaPeriod;
    const my = uM * (mesaPeriod / ctx.spec.circumferenceM);
    const broadFbm = fbm2((ctx.builderSeed + 101) >>> 0, mx, my, mesaOct) * 0.5 + 0.5;
    const broadRidge = ridged2(ctx.ridgedSeed, mx, my, mesaOct);
    mesaField = broadFbm * 0.62 + broadRidge * 0.38;
  }

  // Two distinct stratified sandstone table tiers with flat caprock tops (smoothstep plateaus).
  const notInWash = 1 - arroyoMask * 0.92;
  const benchMask = smoothstep(0.36, 0.64, mesaField) * notInWash;
  const caprockMask = smoothstep(0.6, 0.88, mesaField) * notInWash;
  const mesaH = (benchMask * 0.34 + caprockMask * 0.4) * amp;

  // Sunken emerald desert oasis basins nestled inside calm arroyo bends.
  const oasisWave = dsin(arroyoPhase * 0.5 + 0.9) * dcos(uNorm * 6.0 + macroFbm * 2.0);
  const oasisMask =
    arroyoMask * smoothstep(0.32, 0.72, oasisWave) * (1 - smoothstep(0.65, 0.92, absU));

  const desertFloorH =
    (0.055 + 0.045 * (macroFbm * 0.5 + 0.5) + 0.08 * smoothstep(0.76, 0.98, absU)) * amp +
    desertRippleH;
  const arroyoFloorH = (0.015 + 0.015 * (macroFbm * 0.5 + 0.5)) * amp + desertRippleH * 0.4;
  const oasisFloorH = -clamp(amp * 0.018, 3.5, 7.5);

  const landH =
    (desertFloorH + mesaH) * (1 - arroyoMask * 0.65) + arroyoFloorH * (arroyoMask * 0.65);
  const heightM = landH * (1 - oasisMask) + oasisFloorH * oasisMask;

  return { heightM, benchMask, caprockMask, oasisMask };
}

function classifyMesaMaterial(
  ctx: RingContext,
  heightM: number,
  benchMask: number,
  caprockMask: number,
  oasisMask: number,
): MaterialId {
  const ids = ctx.materialIds;
  if (heightM <= SEA_LEVEL_M) return ids.water;
  if (oasisMask > 0.22 && heightM < 5.5) return ids.grass;
  if (benchMask > 0.28 || caprockMask > 0.2) return ids.rock;
  return ids.sand;
}

function mesaHeightAt(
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
  return evalMesaSample(ctx, sWrapM, sNorm, safeU, uNorm, octaves).heightM;
}

function mesaMaterialAt(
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
  const sample = evalMesaSample(ctx, sWrapM, sNorm, safeU, uNorm, TERRAIN_OCTAVES);
  const h = heightM !== undefined && Number.isFinite(heightM) ? heightM : sample.heightM;
  return classifyMesaMaterial(ctx, h, sample.benchMask, sample.caprockMask, sample.oasisMask);
}

function mesaSampleCoarse(ctx: RingContext, sNorm: number, uNorm: number): CoarseSample {
  const safeS = Number.isFinite(sNorm) ? floorMod(sNorm, 1) : 0;
  const safeU = Number.isFinite(uNorm) ? clamp(uNorm, -1, 1) : 0;
  const sWrapM = safeS * ctx.spec.circumferenceM;
  const uM = safeU * ctx.halfWidthM;
  const sample = evalMesaSample(ctx, sWrapM, safeS, uM, safeU, 3);
  const material = classifyMesaMaterial(
    ctx,
    sample.heightM,
    sample.benchMask,
    sample.caprockMask,
    sample.oasisMask,
  );
  const water = sample.heightM <= SEA_LEVEL_M;
  const albedo: readonly [number, number, number] = water
    ? [0.08, 0.38, 0.34]
    : material === ctx.materialIds.rock
      ? [0.66, 0.32, 0.22]
      : material === ctx.materialIds.grass
        ? [0.24, 0.48, 0.22]
        : [0.78, 0.56, 0.38];
  return { heightM: sample.heightM, albedo, water, material };
}

const colMacroX = new Float64Array(TILE_HEIGHT_SAMPLES);
const colLx = new Float64Array(TILE_HEIGHT_SAMPLES);
const colMx = new Float64Array(TILE_HEIGHT_SAMPLES);
const colWashWave = new Float64Array(TILE_HEIGHT_SAMPLES);
const colOasisSin = new Float64Array(TILE_HEIGHT_SAMPLES);

function mesaGenerateTile(ctx: RingContext, key: TileKey): TileData {
  const { level, ts, tu } = key;
  assertTileLevel(level);
  if (!Number.isSafeInteger(ts) || !Number.isSafeInteger(tu)) {
    throw new RangeError(`mesa-buttes-v1: tile coordinates (${ts}, ${tu}) must be safe integers`);
  }
  const step = 1 << level;
  const octaves = octavesForLevel(level);
  const safeOct = Math.max(0, Math.min(TERRAIN_OCTAVES, Math.floor(octaves)));
  // Exact coarse-LOD wrap: only wrap `ts` when `tilesAround0` is evenly divisible by `step`
  // so non-PoT cylinders (e.g. islandThree tilesAround0 = 320 at level 7, step = 128) do not alias ts = 2 onto ts = 0.
  const wrappedTs = ctx.tilesAround0 % step === 0 ? floorMod(ts, ctx.tilesAround0 / step) : ts;
  const baseSM = wrappedTs * step * TILE_BASE_M;
  const baseUM = tu * step * TILE_BASE_M;

  const amp = mesaAmplitudeM(ctx);
  const mesaPeriod = mesaCellPeriodS(ctx);
  const arroyoCount = arroyoPeriodS(ctx);

  const wasmTile = evalMesaButtesTileWasm(
    ctx,
    step,
    wrappedTs,
    tu,
    safeOct,
    amp,
    mesaPeriod,
    arroyoCount,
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

  const c = ctx.spec.circumferenceM;
  const invC = 1 / c;
  const mesaScaleU = mesaPeriod * invC;
  const oasisFloorH = -clamp(amp * 0.018, 3.5, 7.5);
  const mesaFbmSeed = (ctx.builderSeed + 101) >>> 0;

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
  const mesaOct =
    safeOct > 0
      ? {
          octaves: 1,
          lacunarity: 2 as const,
          gain: 0.5,
          firstPeriodX: mesaPeriod,
          firstPeriodY: 0,
        }
      : null;

  for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
    const sWrapM = floorMod(baseSM + (col - 1) * step, c);
    const sNorm = sWrapM * invC;
    const arroyoPhase = sNorm * TWO_PI * arroyoCount + ctx.builderBandPhase;
    colMacroX[col] = sNorm * ctx.builderPeriodS;
    colLx[col] = sWrapM * INV_LOCAL_CELL0;
    colMx[col] = sNorm * mesaPeriod;
    colWashWave[col] = 0.38 * dsin(arroyoPhase) + 0.2 * dcos(arroyoPhase * 0.5);
    colOasisSin[col] = dsin(arroyoPhase * 0.5 + 0.9);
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
    const my = uM * mesaScaleU;
    const rowRimLift = 0.08 * smoothstep(0.76, 0.98, absU);
    const rowOasisEdge = 1 - smoothstep(0.65, 0.92, absU);
    const rowOasisU = uNorm * 6.0;

    const hRowOff = row * TILE_HEIGHT_SAMPLES;
    const mRow = row - 1;
    const mRowOff = mRow * TILE_MATERIAL_SAMPLES;

    for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
      const macroFbm = fbm2(ctx.builderSeed, colMacroX[col] as number, macroY, ctx.builderOctaves);
      const washCenterU = (colWashWave[col] as number) + macroFbm * 0.24;
      const washDist = Math.abs(uNorm - washCenterU);
      const arroyoMask = 1 - smoothstep(0.035, 0.135, washDist);

      let desertRippleH = 0;
      let mesaField = 0.4;
      if (localOct && mesaOct) {
        desertRippleH = fbm2(ctx.fbmSeed, colLx[col] as number, ly, localOct) * amp * 0.032;
        const mx = colMx[col] as number;
        const broadFbm = fbm2(mesaFbmSeed, mx, my, mesaOct) * 0.5 + 0.5;
        const broadRidge = ridged2(ctx.ridgedSeed, mx, my, mesaOct);
        mesaField = broadFbm * 0.62 + broadRidge * 0.38;
      }

      const notInWash = 1 - arroyoMask * 0.92;
      const benchMask = smoothstep(0.36, 0.64, mesaField) * notInWash;
      const caprockMask = smoothstep(0.6, 0.88, mesaField) * notInWash;
      const mesaH = (benchMask * 0.34 + caprockMask * 0.4) * amp;

      const oasisWave = (colOasisSin[col] as number) * dcos(rowOasisU + macroFbm * 2.0);
      const oasisMask = arroyoMask * smoothstep(0.32, 0.72, oasisWave) * rowOasisEdge;

      const desertFloorH =
        (0.055 + 0.045 * (macroFbm * 0.5 + 0.5) + rowRimLift) * amp + desertRippleH;
      const arroyoFloorH = (0.015 + 0.015 * (macroFbm * 0.5 + 0.5)) * amp + desertRippleH * 0.4;

      const landH =
        (desertFloorH + mesaH) * (1 - arroyoMask * 0.65) + arroyoFloorH * (arroyoMask * 0.65);
      const h = landH * (1 - oasisMask) + oasisFloorH * oasisMask;

      heights[hRowOff + col] = h;
      if (h < minH) minH = h;
      if (h > maxH) maxH = h;
      const mCol = col - 1;
      if (mRow >= 0 && mRow < TILE_MATERIAL_SAMPLES && mCol >= 0 && mCol < TILE_MATERIAL_SAMPLES) {
        material[mRowOff + mCol] = classifyMesaMaterial(ctx, h, benchMask, caprockMask, oasisMask);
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

function mesaGenerateOverview(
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
      const sample = mesaSampleCoarse(ctx, sNorm, uNorm);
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

function mesaGroundFor(ctx: RingContext): Ground {
  const C = ctx.spec.circumferenceM;
  const halfW = ctx.halfWidthM;
  const evalAtAbs = (sAbsM: number, uM: number): number => {
    const sWrapM = floorMod(sAbsM, C);
    return evalMesaSample(
      ctx,
      sWrapM,
      sWrapM / C,
      uM,
      clamp(uM * ctx.invHalfWidthM, -1, 1),
      TERRAIN_OCTAVES,
    ).heightM;
  };
  const sampleAt = (ts0: number, s: number, u: number): number =>
    mesaHeightAt(ctx, ts0, s, clamp(u, -halfW, halfW), TERRAIN_OCTAVES);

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

/** Built-in Mesa Buttes pluggable world generator (`'mesa-buttes-v1'`, #2219). */
export const mesaButtesV1Generator: WorldGenerator = Object.freeze({
  id: 'mesa-buttes-v1',
  label: 'Mesa Buttes',
  summary:
    'Monument-Valley stratified red-rock mesas, broad flat-topped sandstone buttes, winding dry arroyos, and emerald oasis basins.',
  supportsEnds: Object.freeze(['rim', 'caps'] as const),
  heightAt: mesaHeightAt,
  materialAt: mesaMaterialAt,
  sampleCoarse: mesaSampleCoarse,
  generateTile: mesaGenerateTile,
  generateOverview: mesaGenerateOverview,
  groundFor: mesaGroundFor,
});

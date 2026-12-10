// Pluggable Obsidian Basalt Steppes world generator (`'obsidian-steppes-v1'`, #2219).
// Dramatic stepped columnar basalt plateaus, fractured obsidian scarps, windswept high mesas,
// and deep cold tectonic rift lakes designed to shine from high-altitude flight (200 m -> 5 km).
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
import { evalObsidianSteppesTileWasm } from './obsidian-steppes-wasm/runtime.ts';
import type { WorldGenerator } from './types.ts';

const TWO_PI = 2 * Math.PI;
const INV_TILE_BASE = 1 / TILE_BASE_M;
const INV_LOCAL_CELL0 = 1 / LOCAL_CELL0_M;
const CAPSULE_NORMAL_EPS_M = 0.25;
const CAPSULE_MAX_SWEEP_STEPS = 512;

interface ObsidianSteppeEval {
  readonly heightM: number;
  readonly scarpMask: number;
  readonly riftMask: number;
  readonly shoreMask: number;
  readonly amp: number;
}

function obsidianAmplitudeM(ctx: RingContext): number {
  const r = Number.isFinite(ctx.spec.radiusM) && ctx.spec.radiusM > 0 ? ctx.spec.radiusM : 3_259.5;
  if (ctx.spec.ends === 'caps') {
    return clamp(r * 0.03, 52, 185);
  }
  return clamp(r * 0.00048, 300, 600);
}

function plateauCellPeriodS(ctx: RingContext): number {
  // Strictly even integer broad basalt tableland & scarp wavelength (~2,400 m open / ~1,200 m caps)
  // keeping coarse CDLOD L3 slopes < 2.0 and L0 slopes < 2.2 with crisp stepped plateau shoulders.
  const targetM = ctx.spec.ends === 'caps' ? 1_200 : 2_400;
  return Math.max(10, Math.round(ctx.spec.circumferenceM / (targetM * 2)) * 2);
}

function riftPeriodS(ctx: RingContext): number {
  // Strictly even integer so both primary and half-harmonic tectonic rift valleys wrap at s = 0 / C.
  return Math.max(4, Math.min(20, Math.round(ctx.builderPeriodS * 0.4) * 2));
}

/** Smooth 3-tier basalt step curve keeping flat mesa tops and sloped columnar scarp risers. */
function basaltStepTerrace(t: number): { readonly level: number; readonly scarp: number } {
  const s1 = smoothstep(0.24, 0.38, t);
  const s2 = smoothstep(0.54, 0.68, t);
  const s3 = smoothstep(0.8, 0.92, t);
  const level = s1 * 0.34 + s2 * 0.36 + s3 * 0.3;
  const scarp = clamp(4 * (s1 * (1 - s1) + s2 * (1 - s2) + s3 * (1 - s3)), 0, 1);
  return { level, scarp };
}

function evalObsidianSteppeSample(
  ctx: RingContext,
  sWrapM: number,
  sNorm: number,
  uM: number,
  uNorm: number,
  octaves: number,
): ObsidianSteppeEval {
  const amp = obsidianAmplitudeM(ctx);
  const platPeriod = plateauCellPeriodS(ctx);
  const riftCount = riftPeriodS(ctx);
  const absU = Math.abs(uNorm);

  // 1. Macro tectonic rift lake corridor bisecting broad volcanic basalt tablelands.
  const macroX = sNorm * ctx.builderPeriodS;
  const macroY = uNorm * 2.0;
  const macroFbm = fbm2(ctx.builderSeed, macroX, macroY, ctx.builderOctaves);

  const riftPhase = sNorm * TWO_PI * riftCount + ctx.builderBandPhase;
  const riftCenterU = 0.24 * dsin(riftPhase) + 0.12 * dcos(riftPhase * 0.5) + macroFbm * 0.14;
  const riftDist = Math.abs(uNorm - riftCenterU);

  // 2. Stepped basalt plateaus, fractured obsidian scarps & windswept high mesas.
  const safeOct = Math.max(0, Math.min(4, Math.floor(octaves)));
  let detailH = 0;
  let plateauField = 0.5;
  let fractureField = 0.35;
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

    const platOct = {
      octaves: 1,
      lacunarity: 2 as const,
      gain: 0.5,
      firstPeriodX: platPeriod,
      firstPeriodY: 0,
    };
    const px = sNorm * platPeriod;
    const py = uM * (platPeriod / ctx.spec.circumferenceM);
    plateauField = fbm2((ctx.builderSeed + 503) >>> 0, px, py, platOct) * 0.5 + 0.5;
    fractureField = ridged2(ctx.ridgedSeed, px, py, platOct);
  }

  // Deep cold rift lakes along the fault trench + secondary basin pockets where plateauField dips.
  const primaryRift = (1 - smoothstep(0.08, 0.26, riftDist)) * (1 - smoothstep(0.72, 0.94, absU));
  const faultPocket =
    (1 - smoothstep(0.18, 0.36, plateauField)) *
    (1 - smoothstep(0.24, 0.56, riftDist)) *
    (1 - smoothstep(0.7, 0.92, absU));
  const riftMask = clamp(Math.max(primaryRift, faultPocket * 0.92), 0, 1);

  const mesaInput = clamp(
    plateauField * 0.62 + (macroFbm * 0.5 + 0.5) * 0.24 + smoothstep(0.62, 0.98, absU) * 0.34,
    0,
    1,
  );
  const terraced = basaltStepTerrace(mesaInput);
  const obsidianRidge = smoothstep(0.62, 0.92, fractureField) * (1 - riftMask);
  const scarpMask = clamp(Math.max(terraced.scarp, obsidianRidge * 0.9), 0, 1);

  const steppeH = (0.06 + 0.56 * terraced.level + 0.18 * obsidianRidge) * amp + detailH;
  const riftBedH = -clamp(amp * 0.048, 9.0, 26.0) - 4.0 * primaryRift;

  const heightM = steppeH * (1 - riftMask) + riftBedH * riftMask;
  const shoreMask = smoothstep(0.18, 0.44, riftMask) * (1 - smoothstep(0.44, 0.72, riftMask));

  return { heightM, scarpMask, riftMask, shoreMask, amp };
}

function classifyObsidianMaterial(
  ctx: RingContext,
  heightM: number,
  scarpMask: number,
  shoreMask: number,
  amp: number,
): MaterialId {
  const ids = ctx.materialIds;
  if (heightM <= SEA_LEVEL_M) return ids.water;
  if (shoreMask > 0.18 && heightM < 12.0) return ids.sand;
  if (scarpMask > 0.28 || heightM > amp * 0.54) return ids.rock;
  return ids.grass;
}

function obsidianHeightAt(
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
  return evalObsidianSteppeSample(ctx, sWrapM, sNorm, safeU, uNorm, octaves).heightM;
}

function obsidianMaterialAt(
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
  const sample = evalObsidianSteppeSample(ctx, sWrapM, sNorm, safeU, uNorm, TERRAIN_OCTAVES);
  const h = heightM !== undefined && Number.isFinite(heightM) ? heightM : sample.heightM;
  return classifyObsidianMaterial(ctx, h, sample.scarpMask, sample.shoreMask, sample.amp);
}

function obsidianSampleCoarse(ctx: RingContext, sNorm: number, uNorm: number): CoarseSample {
  const safeS = Number.isFinite(sNorm) ? floorMod(sNorm, 1) : 0;
  const safeU = Number.isFinite(uNorm) ? clamp(uNorm, -1, 1) : 0;
  const sWrapM = safeS * ctx.spec.circumferenceM;
  const uM = safeU * ctx.halfWidthM;
  const sample = evalObsidianSteppeSample(ctx, sWrapM, safeS, uM, safeU, 3);
  const material = classifyObsidianMaterial(
    ctx,
    sample.heightM,
    sample.scarpMask,
    sample.shoreMask,
    sample.amp,
  );
  const water = sample.heightM <= SEA_LEVEL_M;
  const albedo: readonly [number, number, number] = water
    ? [0.06, 0.24, 0.4]
    : material === ctx.materialIds.sand
      ? [0.24, 0.23, 0.25]
      : material === ctx.materialIds.rock
        ? [0.18, 0.19, 0.23]
        : [0.38, 0.42, 0.24];
  return { heightM: sample.heightM, albedo, water, material };
}

const colMacroX = new Float64Array(TILE_HEIGHT_SAMPLES);
const colLx = new Float64Array(TILE_HEIGHT_SAMPLES);
const colPx = new Float64Array(TILE_HEIGHT_SAMPLES);
const colRiftWave = new Float64Array(TILE_HEIGHT_SAMPLES);

function obsidianGenerateTile(ctx: RingContext, key: TileKey): TileData {
  const { level, ts, tu } = key;
  assertTileLevel(level);
  if (!Number.isSafeInteger(ts) || !Number.isSafeInteger(tu)) {
    throw new RangeError(
      `obsidian-steppes-v1: tile coordinates (${ts}, ${tu}) must be safe integers`,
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
  const amp = obsidianAmplitudeM(ctx);
  const platPeriod = plateauCellPeriodS(ctx);
  const platScaleU = platPeriod * invC;
  const riftCount = riftPeriodS(ctx);
  const baseRiftBedH = -clamp(amp * 0.048, 9.0, 26.0);

  const wasmTile = evalObsidianSteppesTileWasm(
    ctx,
    step,
    wrappedTs,
    tu,
    safeOct,
    amp,
    platPeriod,
    riftCount,
    baseRiftBedH,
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

  const platSeed = (ctx.builderSeed + 503) >>> 0;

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
  const platOct =
    safeOct > 0
      ? {
          octaves: 1,
          lacunarity: 2 as const,
          gain: 0.5,
          firstPeriodX: platPeriod,
          firstPeriodY: 0,
        }
      : null;

  for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
    const sWrapM = floorMod(baseSM + (col - 1) * step, c);
    const sNorm = sWrapM * invC;
    const riftPhase = sNorm * TWO_PI * riftCount + ctx.builderBandPhase;
    colMacroX[col] = sNorm * ctx.builderPeriodS;
    colLx[col] = sWrapM * INV_LOCAL_CELL0;
    colPx[col] = sNorm * platPeriod;
    colRiftWave[col] = 0.24 * dsin(riftPhase) + 0.12 * dcos(riftPhase * 0.5);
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
    const py = uM * platScaleU;
    const rowRimLift = smoothstep(0.62, 0.98, absU) * 0.34;
    const rowRiftFade = 1 - smoothstep(0.72, 0.94, absU);
    const rowPocketFade = 1 - smoothstep(0.7, 0.92, absU);

    const hRowOff = row * TILE_HEIGHT_SAMPLES;
    const mRow = row - 1;
    const mRowOff = mRow * TILE_MATERIAL_SAMPLES;

    for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
      const macroFbm = fbm2(ctx.builderSeed, colMacroX[col] as number, macroY, ctx.builderOctaves);
      const riftCenterU = (colRiftWave[col] as number) + macroFbm * 0.14;
      const riftDist = Math.abs(uNorm - riftCenterU);

      let detailH = 0;
      let plateauField = 0.5;
      let fractureField = 0.35;
      if (localOct && platOct) {
        detailH = fbm2(ctx.fbmSeed, colLx[col] as number, ly, localOct) * amp * 0.011;
        const px = colPx[col] as number;
        plateauField = fbm2(platSeed, px, py, platOct) * 0.5 + 0.5;
        fractureField = ridged2(ctx.ridgedSeed, px, py, platOct);
      }

      const primaryRift = (1 - smoothstep(0.08, 0.26, riftDist)) * rowRiftFade;
      const faultPocket =
        (1 - smoothstep(0.18, 0.36, plateauField)) *
        (1 - smoothstep(0.24, 0.56, riftDist)) *
        rowPocketFade;
      const riftMask = clamp(Math.max(primaryRift, faultPocket * 0.92), 0, 1);

      const mesaInput = clamp(
        plateauField * 0.62 + (macroFbm * 0.5 + 0.5) * 0.24 + rowRimLift,
        0,
        1,
      );
      const terraced = basaltStepTerrace(mesaInput);
      const obsidianRidge = smoothstep(0.62, 0.92, fractureField) * (1 - riftMask);
      const scarpMask = clamp(Math.max(terraced.scarp, obsidianRidge * 0.9), 0, 1);

      const steppeH = (0.06 + 0.56 * terraced.level + 0.18 * obsidianRidge) * amp + detailH;
      const riftBedH = baseRiftBedH - 4.0 * primaryRift;

      const h = steppeH * (1 - riftMask) + riftBedH * riftMask;
      const shoreMask = smoothstep(0.18, 0.44, riftMask) * (1 - smoothstep(0.44, 0.72, riftMask));

      heights[hRowOff + col] = h;
      if (h < minH) minH = h;
      if (h > maxH) maxH = h;
      const mCol = col - 1;
      if (mRow >= 0 && mRow < TILE_MATERIAL_SAMPLES && mCol >= 0 && mCol < TILE_MATERIAL_SAMPLES) {
        material[mRowOff + mCol] = classifyObsidianMaterial(ctx, h, scarpMask, shoreMask, amp);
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

function obsidianGenerateOverview(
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
      const sample = obsidianSampleCoarse(ctx, sNorm, uNorm);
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

function obsidianGroundFor(ctx: RingContext): Ground {
  const C = ctx.spec.circumferenceM;
  const halfW = ctx.halfWidthM;
  const evalAtAbs = (sAbsM: number, uM: number): number => {
    const sWrapM = floorMod(sAbsM, C);
    return evalObsidianSteppeSample(
      ctx,
      sWrapM,
      sWrapM / C,
      uM,
      clamp(uM * ctx.invHalfWidthM, -1, 1),
      TERRAIN_OCTAVES,
    ).heightM;
  };
  const sampleAt = (ts0: number, s: number, u: number): number =>
    obsidianHeightAt(ctx, ts0, s, clamp(u, -halfW, halfW), TERRAIN_OCTAVES);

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

/** Built-in Obsidian Basalt Steppes pluggable world generator (`'obsidian-steppes-v1'`, #2219). */
export const obsidianSteppesV1Generator: WorldGenerator = Object.freeze({
  id: 'obsidian-steppes-v1',
  label: 'Obsidian Basalt Steppes',
  summary:
    'Stepped columnar basalt plateaus, fractured obsidian scarps, windswept high mesas, and deep cold tectonic rift lakes sculpted for high-altitude flight.',
  supportsEnds: Object.freeze(['rim', 'caps'] as const),
  heightAt: obsidianHeightAt,
  materialAt: obsidianMaterialAt,
  sampleCoarse: obsidianSampleCoarse,
  generateTile: obsidianGenerateTile,
  generateOverview: obsidianGenerateOverview,
  groundFor: obsidianGroundFor,
});

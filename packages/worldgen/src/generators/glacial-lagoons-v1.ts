// Pluggable Iceberg Glacial Lagoons world generator (`'glacial-lagoons-v1'`, #2219).
// Jökulsárlón serrated alpine moraines & calving glacier headwalls emptying into proglacial
// lagoons (-6..-18 m) framed by braided outwash plains and sculpted coastal barrier spits.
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
import { evalGlacialLagoonsTileWasm } from './glacial-lagoons-wasm/runtime.ts';
import type { WorldGenerator } from './types.ts';

const TWO_PI = 2 * Math.PI;
const INV_TILE_BASE = 1 / TILE_BASE_M;
const INV_LOCAL_CELL0 = 1 / LOCAL_CELL0_M;
const CAPSULE_NORMAL_EPS_M = 0.25;
const CAPSULE_MAX_SWEEP_STEPS = 512;

interface GlacialLagoonEval {
  readonly heightM: number;
  readonly moraineMask: number;
  readonly spitMask: number;
  readonly glacierIceMask: number;
  readonly amp: number;
}

function lagoonAmplitudeM(ctx: RingContext): number {
  const r = Number.isFinite(ctx.spec.radiusM) && ctx.spec.radiusM > 0 ? ctx.spec.radiusM : 3_259.5;
  if (ctx.spec.ends === 'caps') {
    return clamp(r * 0.03, 50, 185);
  }
  return clamp(r * 0.00044, 280, 580);
}

function moraineCellPeriodS(ctx: RingContext): number {
  // Strictly even integer broad moraine & glacier headwall wavelength (~1,900 m open / ~1,050 m caps)
  // keeping coarse CDLOD L3 slopes < 2.0 and L0 slopes < 2.2.
  const targetM = ctx.spec.ends === 'caps' ? 1_050 : 1_900;
  return Math.max(10, Math.round(ctx.spec.circumferenceM / (targetM * 2)) * 2);
}

function spitPeriodS(ctx: RingContext): number {
  // Strictly even integer so both primary and half-harmonic lagoon pockets & barrier spits wrap at s = 0 / C.
  return Math.max(4, Math.min(20, Math.round(ctx.builderPeriodS * 0.4) * 2));
}

function evalGlacialLagoonSample(
  ctx: RingContext,
  sWrapM: number,
  sNorm: number,
  uM: number,
  uNorm: number,
  octaves: number,
): GlacialLagoonEval {
  const amp = lagoonAmplitudeM(ctx);
  const morainePeriod = moraineCellPeriodS(ctx);
  const spitCount = spitPeriodS(ctx);

  // 1. Macro coastal meander & glacier headwall envelope.
  const macroX = sNorm * ctx.builderPeriodS;
  const macroY = uNorm * 2.0;
  const macroFbm = fbm2(ctx.builderSeed, macroX, macroY, ctx.builderOctaves);

  const spitPhase = sNorm * TWO_PI * spitCount + ctx.builderBandPhase;
  const centerShiftU = 0.14 * dsin(spitPhase) + 0.08 * dcos(spitPhase * 0.5) + macroFbm * 0.12;
  const absU = Math.abs(uNorm - centerShiftU);

  // 2. Sculpted coastal barrier spits & braided outwash flats along the central channel (`absU < 0.15`),
  // deep proglacial iceberg lagoons (`0.12..0.48`), and calving glacier headwalls + moraines (`> 0.46`).
  const pocketWave = dsin(spitPhase * 0.5 + 0.7) * 0.65 + dcos(spitPhase) * 0.35 + macroFbm * 0.45;
  const breachMask = smoothstep(0.56, 0.86, dcos(spitPhase * 0.5 - 0.5) + macroFbm * 0.3);
  const spitMask = (1 - smoothstep(0.05, 0.16, absU)) * (1 - breachMask * 0.82);

  const lagoonBand = smoothstep(0.08, 0.2, absU) * (1 - smoothstep(0.42, 0.56, absU));
  const lagoonMask = lagoonBand * smoothstep(-0.48, 0.18, pocketWave) * (1 - spitMask * 0.9);
  const moraineMask = smoothstep(0.44, 0.72, absU + macroFbm * 0.08);

  // 3. Serrated alpine moraines, glacier domes & braided outwash micro-relief.
  const safeOct = Math.max(0, Math.min(4, Math.floor(octaves)));
  let gravelRippleH = 0;
  let moraineField = 0.4;
  let ridgeField = 0.35;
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
    gravelRippleH = fbm2(ctx.fbmSeed, lx, ly, localOct) * amp * 0.014;

    const moraineOct = {
      octaves: 1,
      lacunarity: 2 as const,
      gain: 0.5,
      firstPeriodX: morainePeriod,
      firstPeriodY: 0,
    };
    const mx = sNorm * morainePeriod;
    const my = uM * (morainePeriod / ctx.spec.circumferenceM);
    const broadFbm = fbm2((ctx.builderSeed + 277) >>> 0, mx, my, moraineOct) * 0.5 + 0.5;
    ridgeField = ridged2(ctx.ridgedSeed, mx, my, moraineOct);
    moraineField = broadFbm * 0.56 + ridgeField * 0.44;
  }

  // Outwash plain & low black-sand barrier spit (+2..+20 m) vs proglacial lagoon (-6..-18 m).
  const outwashH = (0.022 + 0.024 * (macroFbm * 0.5 + 0.5)) * amp + gravelRippleH * 0.5;
  const spitH = 3.5 + 6.5 * smoothstep(0.15, 0.85, moraineField) + gravelRippleH * 0.2;
  const lagoonBedH = -clamp(amp * 0.032, 6.0, 18.0) - 3.0 * smoothstep(0.1, 0.8, pocketWave);
  const headwallH = moraineMask * (0.28 + 0.58 * moraineField) * amp + moraineMask * gravelRippleH;

  const coastH = outwashH * (1 - spitMask) + spitH * spitMask;
  const basinH = coastH * (1 - lagoonMask) + lagoonBedH * lagoonMask;
  const heightM = basinH + headwallH;

  const glacierIceMask =
    moraineMask * smoothstep(0.28, 0.62, moraineField) * (1 - ridgeField * 0.35);

  return { heightM, moraineMask, spitMask, glacierIceMask, amp };
}

function classifyGlacialLagoonMaterial(
  ctx: RingContext,
  heightM: number,
  moraineMask: number,
  spitMask: number,
  glacierIceMask: number,
  amp: number,
): MaterialId {
  const ids = ctx.materialIds;
  if (heightM <= SEA_LEVEL_M) return ids.water;
  if (spitMask > 0.32 && heightM < 14) return ids.sand;
  if (glacierIceMask > 0.32 || heightM > amp * 0.42) return ids.snow;
  if (moraineMask > 0.25 || heightM > amp * 0.16) return ids.rock;
  return ids.grass;
}

function glacialLagoonHeightAt(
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
  return evalGlacialLagoonSample(ctx, sWrapM, sNorm, safeU, uNorm, octaves).heightM;
}

function glacialLagoonMaterialAt(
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
  const sample = evalGlacialLagoonSample(ctx, sWrapM, sNorm, safeU, uNorm, TERRAIN_OCTAVES);
  const h = heightM !== undefined && Number.isFinite(heightM) ? heightM : sample.heightM;
  return classifyGlacialLagoonMaterial(
    ctx,
    h,
    sample.moraineMask,
    sample.spitMask,
    sample.glacierIceMask,
    sample.amp,
  );
}

function glacialLagoonSampleCoarse(ctx: RingContext, sNorm: number, uNorm: number): CoarseSample {
  const safeS = Number.isFinite(sNorm) ? floorMod(sNorm, 1) : 0;
  const safeU = Number.isFinite(uNorm) ? clamp(uNorm, -1, 1) : 0;
  const sWrapM = safeS * ctx.spec.circumferenceM;
  const uM = safeU * ctx.halfWidthM;
  const sample = evalGlacialLagoonSample(ctx, sWrapM, safeS, uM, safeU, 3);
  const material = classifyGlacialLagoonMaterial(
    ctx,
    sample.heightM,
    sample.moraineMask,
    sample.spitMask,
    sample.glacierIceMask,
    sample.amp,
  );
  const water = sample.heightM <= SEA_LEVEL_M;
  const albedo: readonly [number, number, number] = water
    ? [0.12, 0.44, 0.56]
    : material === ctx.materialIds.snow
      ? [0.84, 0.92, 0.97]
      : material === ctx.materialIds.rock
        ? [0.34, 0.36, 0.4]
        : material === ctx.materialIds.sand
          ? [0.24, 0.25, 0.28]
          : [0.26, 0.42, 0.28];
  return { heightM: sample.heightM, albedo, water, material };
}

const colMacroX = new Float64Array(TILE_HEIGHT_SAMPLES);
const colLx = new Float64Array(TILE_HEIGHT_SAMPLES);
const colMx = new Float64Array(TILE_HEIGHT_SAMPLES);
const colCenterWave = new Float64Array(TILE_HEIGHT_SAMPLES);
const colPocketBase = new Float64Array(TILE_HEIGHT_SAMPLES);
const colBreachCos = new Float64Array(TILE_HEIGHT_SAMPLES);

function glacialLagoonGenerateTile(ctx: RingContext, key: TileKey): TileData {
  const { level, ts, tu } = key;
  assertTileLevel(level);
  if (!Number.isSafeInteger(ts) || !Number.isSafeInteger(tu)) {
    throw new RangeError(
      `glacial-lagoons-v1: tile coordinates (${ts}, ${tu}) must be safe integers`,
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
  const amp = lagoonAmplitudeM(ctx);
  const morainePeriod = moraineCellPeriodS(ctx);
  const moraineScaleU = morainePeriod * invC;
  const spitCount = spitPeriodS(ctx);
  const baseLagoonBedH = -clamp(amp * 0.032, 6.0, 18.0);

  const wasmTile = evalGlacialLagoonsTileWasm(
    ctx,
    step,
    wrappedTs,
    tu,
    safeOct,
    amp,
    morainePeriod,
    spitCount,
    baseLagoonBedH,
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

  const moraineFbmSeed = (ctx.builderSeed + 277) >>> 0;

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
  const moraineOct =
    safeOct > 0
      ? {
          octaves: 1,
          lacunarity: 2 as const,
          gain: 0.5,
          firstPeriodX: morainePeriod,
          firstPeriodY: 0,
        }
      : null;

  for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
    const sWrapM = floorMod(baseSM + (col - 1) * step, c);
    const sNorm = sWrapM * invC;
    const spitPhase = sNorm * TWO_PI * spitCount + ctx.builderBandPhase;
    colMacroX[col] = sNorm * ctx.builderPeriodS;
    colLx[col] = sWrapM * INV_LOCAL_CELL0;
    colMx[col] = sNorm * morainePeriod;
    colCenterWave[col] = 0.14 * dsin(spitPhase) + 0.08 * dcos(spitPhase * 0.5);
    colPocketBase[col] = dsin(spitPhase * 0.5 + 0.7) * 0.65 + dcos(spitPhase) * 0.35;
    colBreachCos[col] = dcos(spitPhase * 0.5 - 0.5);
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
    const my = uM * moraineScaleU;

    const hRowOff = row * TILE_HEIGHT_SAMPLES;
    const mRow = row - 1;
    const mRowOff = mRow * TILE_MATERIAL_SAMPLES;

    for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
      const macroFbm = fbm2(ctx.builderSeed, colMacroX[col] as number, macroY, ctx.builderOctaves);
      const centerShiftU = (colCenterWave[col] as number) + macroFbm * 0.12;
      const absU = Math.abs(uNorm - centerShiftU);

      const pocketWave = (colPocketBase[col] as number) + macroFbm * 0.45;
      const breachMask = smoothstep(0.56, 0.86, (colBreachCos[col] as number) + macroFbm * 0.3);
      const spitMask = (1 - smoothstep(0.05, 0.16, absU)) * (1 - breachMask * 0.82);

      const lagoonBand = smoothstep(0.08, 0.2, absU) * (1 - smoothstep(0.42, 0.56, absU));
      const lagoonMask = lagoonBand * smoothstep(-0.48, 0.18, pocketWave) * (1 - spitMask * 0.9);
      const moraineMask = smoothstep(0.44, 0.72, absU + macroFbm * 0.08);

      let gravelRippleH = 0;
      let moraineField = 0.4;
      let ridgeField = 0.35;
      if (localOct && moraineOct) {
        gravelRippleH = fbm2(ctx.fbmSeed, colLx[col] as number, ly, localOct) * amp * 0.014;
        const mx = colMx[col] as number;
        const broadFbm = fbm2(moraineFbmSeed, mx, my, moraineOct) * 0.5 + 0.5;
        ridgeField = ridged2(ctx.ridgedSeed, mx, my, moraineOct);
        moraineField = broadFbm * 0.56 + ridgeField * 0.44;
      }

      const outwashH = (0.022 + 0.024 * (macroFbm * 0.5 + 0.5)) * amp + gravelRippleH * 0.5;
      const spitH = 3.5 + 6.5 * smoothstep(0.15, 0.85, moraineField) + gravelRippleH * 0.2;
      const lagoonBedH = baseLagoonBedH - 3.0 * smoothstep(0.1, 0.8, pocketWave);
      const headwallH =
        moraineMask * (0.28 + 0.58 * moraineField) * amp + moraineMask * gravelRippleH;

      const coastH = outwashH * (1 - spitMask) + spitH * spitMask;
      const basinH = coastH * (1 - lagoonMask) + lagoonBedH * lagoonMask;
      const h = basinH + headwallH;

      const glacierIceMask =
        moraineMask * smoothstep(0.28, 0.62, moraineField) * (1 - ridgeField * 0.35);

      heights[hRowOff + col] = h;
      if (h < minH) minH = h;
      if (h > maxH) maxH = h;
      const mCol = col - 1;
      if (mRow >= 0 && mRow < TILE_MATERIAL_SAMPLES && mCol >= 0 && mCol < TILE_MATERIAL_SAMPLES) {
        material[mRowOff + mCol] = classifyGlacialLagoonMaterial(
          ctx,
          h,
          moraineMask,
          spitMask,
          glacierIceMask,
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

function glacialLagoonGenerateOverview(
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
      const sample = glacialLagoonSampleCoarse(ctx, sNorm, uNorm);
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

function glacialLagoonGroundFor(ctx: RingContext): Ground {
  const C = ctx.spec.circumferenceM;
  const halfW = ctx.halfWidthM;
  const evalAtAbs = (sAbsM: number, uM: number): number => {
    const sWrapM = floorMod(sAbsM, C);
    return evalGlacialLagoonSample(
      ctx,
      sWrapM,
      sWrapM / C,
      uM,
      clamp(uM * ctx.invHalfWidthM, -1, 1),
      TERRAIN_OCTAVES,
    ).heightM;
  };
  const sampleAt = (ts0: number, s: number, u: number): number =>
    glacialLagoonHeightAt(ctx, ts0, s, clamp(u, -halfW, halfW), TERRAIN_OCTAVES);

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

/** Built-in Iceberg Glacial Lagoons pluggable world generator (`'glacial-lagoons-v1'`, #2219). */
export const glacialLagoonsV1Generator: WorldGenerator = Object.freeze({
  id: 'glacial-lagoons-v1',
  label: 'Iceberg Glacial Lagoons',
  summary:
    'Jökulsárlón serrated alpine moraines and calving glacier headwalls emptying into proglacial lagoons framed by braided outwash plains and barrier spits.',
  supportsEnds: Object.freeze(['rim', 'caps'] as const),
  heightAt: glacialLagoonHeightAt,
  materialAt: glacialLagoonMaterialAt,
  sampleCoarse: glacialLagoonSampleCoarse,
  generateTile: glacialLagoonGenerateTile,
  generateOverview: glacialLagoonGenerateOverview,
  groundFor: glacialLagoonGroundFor,
});

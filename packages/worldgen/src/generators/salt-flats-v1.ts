// Pluggable Salar Salt Flats world generator (`'salt-flats-v1'`, #2219).
// Salar de Uyuni vast mirror-flat crystalline mineral salt plains and shallow reflective
// turquoise brine pans (-1.5..+2.0 m) encircled by smooth-shouldered highland cordillera ridges.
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
import { evalSaltFlatsTileWasm } from './salt-flats-wasm/runtime.ts';
import type { WorldGenerator } from './types.ts';

const TWO_PI = 2 * Math.PI;
const INV_TILE_BASE = 1 / TILE_BASE_M;
const INV_LOCAL_CELL0 = 1 / LOCAL_CELL0_M;
const CAPSULE_NORMAL_EPS_M = 0.25;
const CAPSULE_MAX_SWEEP_STEPS = 512;

interface SalarEval {
  readonly heightM: number;
  readonly cordilleraMask: number;
  readonly islandMask: number;
  readonly brineMask: number;
  readonly amp: number;
}

function salarAmplitudeM(ctx: RingContext): number {
  const r = Number.isFinite(ctx.spec.radiusM) && ctx.spec.radiusM > 0 ? ctx.spec.radiusM : 3_259.5;
  if (ctx.spec.ends === 'caps') {
    return clamp(r * 0.028, 45, 175);
  }
  return clamp(r * 0.00042, 260, 540);
}

function cordilleraCellPeriodS(ctx: RingContext): number {
  // Strictly even integer broad cordillera wavelength (~2,200 m open / ~1,150 m cylinder)
  // so highland ridges and salt-pan dome islands maintain smooth CDLOD slopes (< 2.0 at L3).
  const targetM = ctx.spec.ends === 'caps' ? 1_150 : 2_200;
  return Math.max(10, Math.round(ctx.spec.circumferenceM / (targetM * 2)) * 2);
}

function brinePeriodS(ctx: RingContext): number {
  // Strictly even integer so both primary and half-harmonic brine pan waves wrap smoothly at s = 0 / C.
  return Math.max(4, Math.min(20, Math.round(ctx.builderPeriodS * 0.45) * 2));
}

function evalSalarSample(
  ctx: RingContext,
  sWrapM: number,
  sNorm: number,
  uM: number,
  uNorm: number,
  octaves: number,
): SalarEval {
  const amp = salarAmplitudeM(ctx);
  const ridgePeriod = cordilleraCellPeriodS(ctx);
  const brineCount = brinePeriodS(ctx);
  const absU = Math.abs(uNorm);

  // 1. Macro basin shape & flanking cordillera envelope.
  const macroX = sNorm * ctx.builderPeriodS;
  const macroY = uNorm * 2.0;
  const macroFbm = fbm2(ctx.builderSeed, macroX, macroY, ctx.builderOctaves);

  const cordilleraMask = smoothstep(0.5, 0.84, absU + macroFbm * 0.14);

  // 2. Broad shallow reflective brine pans meandering across the central salt flat.
  const brinePhase = sNorm * TWO_PI * brineCount + ctx.builderBandPhase;
  const brineWave =
    0.55 * dsin(brinePhase + macroFbm * 1.4) * dcos(uNorm * 4.5 + dsin(brinePhase * 0.5) * 1.1) +
    0.45 * dcos(brinePhase * 0.5 - uNorm * 3.0);
  const brineMask = smoothstep(0.06, 0.42, brineWave) * (1 - cordilleraMask);

  // 3. Smooth-shouldered highland cordillera ridges + occasional Isla-Incahuasi dome islands.
  const safeOct = Math.max(0, Math.min(TERRAIN_OCTAVES, Math.floor(octaves)));
  let saltMicroH = 0;
  let ridgeField = 0.35;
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
    saltMicroH = fbm2(ctx.fbmSeed, lx, ly, localOct);

    const ridgeOct = {
      octaves: 1,
      lacunarity: 2 as const,
      gain: 0.5,
      firstPeriodX: ridgePeriod,
      firstPeriodY: 0,
    };
    const rx = sNorm * ridgePeriod;
    const ry = uM * (ridgePeriod / ctx.spec.circumferenceM);
    const broadFbm = fbm2((ctx.builderSeed + 137) >>> 0, rx, ry, ridgeOct) * 0.5 + 0.5;
    const broadRidge = ridged2(ctx.ridgedSeed, rx, ry, ridgeOct);
    ridgeField = broadFbm * 0.58 + broadRidge * 0.42;
  }

  // Mirror-flat crystalline salt crust (+0.4..+1.9 m) vs shallow turquoise brine pan (-1.45..-0.2 m).
  const saltCrustH = 0.85 + 0.55 * (macroFbm * 0.5 + 0.5) + saltMicroH * 0.22;
  const brinePanH = -0.75 - 0.55 * smoothstep(0.28, 0.85, brineWave) + saltMicroH * 0.08;
  const basinH = saltCrustH * (1 - brineMask) + brinePanH * brineMask;

  // Rare desert-cactus rock domes rising gently above the flat salt crust.
  const islandMask =
    smoothstep(0.76, 0.94, ridgeField) * (1 - cordilleraMask) * (1 - brineMask * 0.85);
  const islandH = islandMask * amp * 0.16;

  // Flanking cordillera mountain ring along the edges.
  const cordilleraH =
    cordilleraMask * ((0.22 + 0.62 * ridgeField) * amp + saltMicroH * amp * 0.028);

  const heightM = basinH + islandH + cordilleraH;

  return { heightM, cordilleraMask, islandMask, brineMask, amp };
}

function classifySalarMaterial(
  ctx: RingContext,
  heightM: number,
  cordilleraMask: number,
  islandMask: number,
  amp: number,
): MaterialId {
  const ids = ctx.materialIds;
  if (heightM <= SEA_LEVEL_M) return ids.water;
  // Crystalline salt-flat plain across the low mirror basin.
  if (cordilleraMask < 0.12 && islandMask < 0.2 && heightM < 3.2) return ids.snow;
  // Snow-dusted upper cordillera crests.
  if (heightM > amp * 0.58) return ids.snow;
  // Rocky cordillera walls and salt-flat dome islands.
  if (islandMask >= 0.2 || heightM > amp * 0.24) return ids.rock;
  return ids.sand;
}

function salarHeightAt(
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
  return evalSalarSample(ctx, sWrapM, sNorm, safeU, uNorm, octaves).heightM;
}

function salarMaterialAt(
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
  const sample = evalSalarSample(ctx, sWrapM, sNorm, safeU, uNorm, TERRAIN_OCTAVES);
  const h = heightM !== undefined && Number.isFinite(heightM) ? heightM : sample.heightM;
  return classifySalarMaterial(ctx, h, sample.cordilleraMask, sample.islandMask, sample.amp);
}

function salarSampleCoarse(ctx: RingContext, sNorm: number, uNorm: number): CoarseSample {
  const safeS = Number.isFinite(sNorm) ? floorMod(sNorm, 1) : 0;
  const safeU = Number.isFinite(uNorm) ? clamp(uNorm, -1, 1) : 0;
  const sWrapM = safeS * ctx.spec.circumferenceM;
  const uM = safeU * ctx.halfWidthM;
  const sample = evalSalarSample(ctx, sWrapM, safeS, uM, safeU, 3);
  const material = classifySalarMaterial(
    ctx,
    sample.heightM,
    sample.cordilleraMask,
    sample.islandMask,
    sample.amp,
  );
  const water = sample.heightM <= SEA_LEVEL_M;
  const albedo: readonly [number, number, number] = water
    ? [0.16, 0.62, 0.66]
    : material === ctx.materialIds.snow
      ? [0.92, 0.94, 0.96]
      : material === ctx.materialIds.rock
        ? [0.54, 0.42, 0.36]
        : [0.76, 0.64, 0.5];
  return { heightM: sample.heightM, albedo, water, material };
}

const colMacroX = new Float64Array(TILE_HEIGHT_SAMPLES);
const colLx = new Float64Array(TILE_HEIGHT_SAMPLES);
const colRx = new Float64Array(TILE_HEIGHT_SAMPLES);
const colBrinePhase = new Float64Array(TILE_HEIGHT_SAMPLES);
const colBrineHalfSin = new Float64Array(TILE_HEIGHT_SAMPLES);

function salarGenerateTile(ctx: RingContext, key: TileKey): TileData {
  const { level, ts, tu } = key;
  assertTileLevel(level);
  if (!Number.isSafeInteger(ts) || !Number.isSafeInteger(tu)) {
    throw new RangeError(`salt-flats-v1: tile coordinates (${ts}, ${tu}) must be safe integers`);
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
  const amp = salarAmplitudeM(ctx);
  const ridgePeriod = cordilleraCellPeriodS(ctx);
  const ridgeScaleU = ridgePeriod * invC;
  const brineCount = brinePeriodS(ctx);
  const wasmResult = evalSaltFlatsTileWasm(
    ctx,
    step,
    baseSM,
    baseUM,
    safeOct,
    amp,
    ridgePeriod,
    brineCount,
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
  const ridgeFbmSeed = (ctx.builderSeed + 137) >>> 0;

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
  const ridgeOct =
    safeOct > 0
      ? {
          octaves: 1,
          lacunarity: 2 as const,
          gain: 0.5,
          firstPeriodX: ridgePeriod,
          firstPeriodY: 0,
        }
      : null;

  for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
    const sWrapM = floorMod(baseSM + (col - 1) * step, c);
    const sNorm = sWrapM * invC;
    const brinePhase = sNorm * TWO_PI * brineCount + ctx.builderBandPhase;
    colMacroX[col] = sNorm * ctx.builderPeriodS;
    colLx[col] = sWrapM * INV_LOCAL_CELL0;
    colRx[col] = sNorm * ridgePeriod;
    colBrinePhase[col] = brinePhase;
    colBrineHalfSin[col] = dsin(brinePhase * 0.5) * 1.1;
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
    const ry = uM * ridgeScaleU;
    const rowBrineU45 = uNorm * 4.5;
    const rowBrineU30 = uNorm * 3.0;

    const hRowOff = row * TILE_HEIGHT_SAMPLES;
    const mRow = row - 1;
    const mRowOff = mRow * TILE_MATERIAL_SAMPLES;

    for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
      const macroFbm = fbm2(ctx.builderSeed, colMacroX[col] as number, macroY, ctx.builderOctaves);
      const cordilleraMask = smoothstep(0.5, 0.84, absU + macroFbm * 0.14);

      const bPhase = colBrinePhase[col] as number;
      const brineWave =
        0.55 *
          dsin(bPhase + macroFbm * 1.4) *
          dcos(rowBrineU45 + (colBrineHalfSin[col] as number)) +
        0.45 * dcos(bPhase * 0.5 - rowBrineU30);
      const brineMask = smoothstep(0.06, 0.42, brineWave) * (1 - cordilleraMask);

      let saltMicroH = 0;
      let ridgeField = 0.35;
      if (localOct && ridgeOct) {
        saltMicroH = fbm2(ctx.fbmSeed, colLx[col] as number, ly, localOct);
        const rx = colRx[col] as number;
        const broadFbm = fbm2(ridgeFbmSeed, rx, ry, ridgeOct) * 0.5 + 0.5;
        const broadRidge = ridged2(ctx.ridgedSeed, rx, ry, ridgeOct);
        ridgeField = broadFbm * 0.58 + broadRidge * 0.42;
      }

      const saltCrustH = 0.85 + 0.55 * (macroFbm * 0.5 + 0.5) + saltMicroH * 0.22;
      const brinePanH = -0.75 - 0.55 * smoothstep(0.28, 0.85, brineWave) + saltMicroH * 0.08;
      const basinH = saltCrustH * (1 - brineMask) + brinePanH * brineMask;

      const islandMask =
        smoothstep(0.76, 0.94, ridgeField) * (1 - cordilleraMask) * (1 - brineMask * 0.85);
      const islandH = islandMask * amp * 0.16;

      const cordilleraH =
        cordilleraMask * ((0.22 + 0.62 * ridgeField) * amp + saltMicroH * amp * 0.028);

      const h = basinH + islandH + cordilleraH;

      heights[hRowOff + col] = h;
      if (h < minH) minH = h;
      if (h > maxH) maxH = h;
      const mCol = col - 1;
      if (mRow >= 0 && mRow < TILE_MATERIAL_SAMPLES && mCol >= 0 && mCol < TILE_MATERIAL_SAMPLES) {
        material[mRowOff + mCol] = classifySalarMaterial(ctx, h, cordilleraMask, islandMask, amp);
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

function salarGenerateOverview(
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
      const sample = salarSampleCoarse(ctx, sNorm, uNorm);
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

function salarGroundFor(ctx: RingContext): Ground {
  const C = ctx.spec.circumferenceM;
  const halfW = ctx.halfWidthM;
  const evalAtAbs = (sAbsM: number, uM: number): number => {
    const sWrapM = floorMod(sAbsM, C);
    return evalSalarSample(
      ctx,
      sWrapM,
      sWrapM / C,
      uM,
      clamp(uM * ctx.invHalfWidthM, -1, 1),
      TERRAIN_OCTAVES,
    ).heightM;
  };
  const sampleAt = (ts0: number, s: number, u: number): number =>
    salarHeightAt(ctx, ts0, s, clamp(u, -halfW, halfW), TERRAIN_OCTAVES);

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

/** Built-in Salar Salt Flats pluggable world generator (`'salt-flats-v1'`, #2219). */
export const saltFlatsV1Generator: WorldGenerator = Object.freeze({
  id: 'salt-flats-v1',
  label: 'Salar Salt Flats',
  summary:
    'Salar de Uyuni vast mirror-flat crystalline mineral salt plains and shallow reflective turquoise brine pans encircled by highland cordillera ridges.',
  supportsEnds: Object.freeze(['rim', 'caps'] as const),
  heightAt: salarHeightAt,
  materialAt: salarMaterialAt,
  sampleCoarse: salarSampleCoarse,
  generateTile: salarGenerateTile,
  generateOverview: salarGenerateOverview,
  groundFor: salarGroundFor,
});

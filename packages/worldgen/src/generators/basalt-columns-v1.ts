// Pluggable Basalt Columns world generator (`'basalt-columns-v1'`, #2219).
// Giant's Causeway coastal basalt headlands, stepped columnar cliff shelves, dramatic coastal
// sea-stacks, and sheltered emerald coves (pairs with `?flags=coastal-surf` & `?flags=cliff-spray`).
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
import { evalBasaltColumnsTileWasm } from './basalt-columns-wasm/runtime.ts';
import type { WorldGenerator } from './types.ts';

const TWO_PI = 2 * Math.PI;
const INV_TILE_BASE = 1 / TILE_BASE_M;
const INV_LOCAL_CELL0 = 1 / LOCAL_CELL0_M;
const CAPSULE_NORMAL_EPS_M = 0.25;
const CAPSULE_MAX_SWEEP_STEPS = 512;

interface BasaltEval {
  readonly heightM: number;
  readonly cliffMask: number;
  readonly stackMask: number;
  readonly plateauMask: number;
}

function basaltAmplitudeM(ctx: RingContext): number {
  const r = Number.isFinite(ctx.spec.radiusM) && ctx.spec.radiusM > 0 ? ctx.spec.radiusM : 3_259.5;
  if (ctx.spec.ends === 'caps') {
    return clamp(r * 0.028, 46, 175);
  }
  return clamp(r * 0.00038, 220, 480);
}

function headlandPeriodS(ctx: RingContext): number {
  // Strictly even integer so both headland waves and half-harmonic cove modulations wrap cleanly.
  return Math.max(6, Math.min(28, Math.round(ctx.builderPeriodS * 0.5) * 2));
}

function stackCellPeriodS(ctx: RingContext): number {
  // Broad ~1,650 m open / ~950 m cylinder wavelength for solid coastal sea-stacks & basalt promontories.
  const targetM = ctx.spec.ends === 'caps' ? 950 : 1_650;
  return Math.max(10, Math.round(ctx.spec.circumferenceM / (targetM * 2)) * 2);
}

/** Smooth 4-tier Giant's Causeway columnar shelf profile (C1 continuous, zero step spikes). */
function smoothColumnarSteps(t01: number): number {
  const scaled = clamp(t01, 0, 1) * 4;
  const tier = Math.floor(scaled);
  const frac = scaled - tier;
  return (tier + smoothstep(0.16, 0.84, frac)) * 0.25;
}

function evalBasaltSample(
  ctx: RingContext,
  sWrapM: number,
  sNorm: number,
  uM: number,
  uNorm: number,
  octaves: number,
): BasaltEval {
  const amp = basaltAmplitudeM(ctx);
  const headlandCount = headlandPeriodS(ctx);
  const stackPeriod = stackCellPeriodS(ctx);
  const absU = Math.abs(uNorm);

  // 1. Macro coastal geography: sheltered emerald sea coves in the center flanked by jutting
  // columnar basalt headlands along both shores.
  const macroX = sNorm * ctx.builderPeriodS;
  const macroY = uNorm * 2.2;
  const macroFbm = fbm2(ctx.builderSeed, macroX, macroY, ctx.builderOctaves);

  const headPhase = sNorm * TWO_PI * headlandCount + ctx.builderBandPhase;
  const coastWave = 0.22 * dsin(headPhase) + 0.11 * dcos(headPhase * 0.5 + 0.7) + macroFbm * 0.22;
  // Positive `landCoord` rises smoothly inland from the sheltered central cove belt (`absU ~ 0`).
  const landCoord = absU - (0.34 + coastWave);

  // Stepped columnar basalt headland cliff rising from sea level to moorland crown.
  const rawCliff = smoothstep(-0.04, 0.36, landCoord);
  const steppedCliff = smoothColumnarSteps(rawCliff);
  const plateauMask = smoothstep(0.32, 0.52, landCoord);

  // 2. Dramatic offshore basalt sea-stacks & columnar headland spurs.
  const safeOct = Math.max(0, Math.min(TERRAIN_OCTAVES, Math.floor(octaves)));
  let detailH = 0;
  let stackField = 0.35;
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
    detailH = fbm2(ctx.fbmSeed, lx, ly, localOct) * amp * 0.035;

    const stackOct = {
      octaves: 1,
      lacunarity: 2 as const,
      gain: 0.5,
      firstPeriodX: stackPeriod,
      firstPeriodY: 0,
    };
    const sx = sNorm * stackPeriod;
    const sy = uM * (stackPeriod / ctx.spec.circumferenceM);
    const stackRidge = ridged2(ctx.ridgedSeed, sx, sy, stackOct);
    const stackFbm = fbm2((ctx.builderSeed + 211) >>> 0, sx, sy, stackOct) * 0.5 + 0.5;
    stackField = stackRidge * 0.58 + stackFbm * 0.42;
  }

  // Offshore sea-stack belt just seaward of the basalt headland cliffs.
  const offshoreBelt =
    smoothstep(-0.28, -0.06, landCoord) * (1 - smoothstep(0.02, 0.16, landCoord));
  const stackMask = smoothstep(0.56, 0.86, stackField) * offshoreBelt;
  const stackH = stackMask * (0.28 + 0.16 * stackMask) * amp;

  // Cove seabed (-6..-22 m), stepped basalt causeway shelves (0..0.72 * amp), and rolling headland tops.
  const seaMask = 1 - smoothstep(-0.08, 0.02, landCoord);
  const coveDepthH = -clamp(amp * 0.055, 8, 22) * (0.45 + 0.55 * seaMask) + detailH * 0.25;
  const headlandH =
    (0.02 + steppedCliff * 0.68 + plateauMask * (0.14 + 0.12 * (macroFbm * 0.5 + 0.5))) * amp +
    detailH;

  const baseH = headlandH * (1 - seaMask) + coveDepthH * seaMask;
  const heightM = baseH + stackMask * Math.max(0, stackH - baseH);
  const cliffMask = rawCliff * (1 - plateauMask * 0.85);

  return { heightM, cliffMask, stackMask, plateauMask };
}

function classifyBasaltMaterial(
  ctx: RingContext,
  heightM: number,
  cliffMask: number,
  stackMask: number,
  plateauMask: number,
): MaterialId {
  const ids = ctx.materialIds;
  if (heightM <= SEA_LEVEL_M) return ids.water;
  if (stackMask > 0.22 || cliffMask > 0.24) return ids.rock;
  if (heightM < 3.2 && plateauMask < 0.2) return ids.sand;
  if (plateauMask > 0.45) return ids.grass;
  return ids.rock;
}

function basaltHeightAt(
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
  return evalBasaltSample(ctx, sWrapM, sNorm, safeU, uNorm, octaves).heightM;
}

function basaltMaterialAt(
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
  const sample = evalBasaltSample(ctx, sWrapM, sNorm, safeU, uNorm, TERRAIN_OCTAVES);
  const h = heightM !== undefined && Number.isFinite(heightM) ? heightM : sample.heightM;
  return classifyBasaltMaterial(ctx, h, sample.cliffMask, sample.stackMask, sample.plateauMask);
}

function basaltSampleCoarse(ctx: RingContext, sNorm: number, uNorm: number): CoarseSample {
  const safeS = Number.isFinite(sNorm) ? floorMod(sNorm, 1) : 0;
  const safeU = Number.isFinite(uNorm) ? clamp(uNorm, -1, 1) : 0;
  const sWrapM = safeS * ctx.spec.circumferenceM;
  const uM = safeU * ctx.halfWidthM;
  const sample = evalBasaltSample(ctx, sWrapM, safeS, uM, safeU, 3);
  const material = classifyBasaltMaterial(
    ctx,
    sample.heightM,
    sample.cliffMask,
    sample.stackMask,
    sample.plateauMask,
  );
  const water = sample.heightM <= SEA_LEVEL_M;
  const albedo: readonly [number, number, number] = water
    ? [0.06, 0.26, 0.36]
    : material === ctx.materialIds.rock
      ? [0.2, 0.22, 0.26]
      : material === ctx.materialIds.grass
        ? [0.22, 0.42, 0.24]
        : [0.58, 0.56, 0.5];
  return { heightM: sample.heightM, albedo, water, material };
}

const colMacroX = new Float64Array(TILE_HEIGHT_SAMPLES);
const colLx = new Float64Array(TILE_HEIGHT_SAMPLES);
const colSx = new Float64Array(TILE_HEIGHT_SAMPLES);
const colCoastWave = new Float64Array(TILE_HEIGHT_SAMPLES);

function basaltGenerateTile(ctx: RingContext, key: TileKey): TileData {
  const { level, ts, tu } = key;
  assertTileLevel(level);
  if (!Number.isSafeInteger(ts) || !Number.isSafeInteger(tu)) {
    throw new RangeError(
      `basalt-columns-v1: tile coordinates (${ts}, ${tu}) must be safe integers`,
    );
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
  const amp = basaltAmplitudeM(ctx);
  const headlandCount = headlandPeriodS(ctx);
  const stackPeriod = stackCellPeriodS(ctx);
  const stackScaleU = stackPeriod * invC;
  const coveBaseDepth = -clamp(amp * 0.055, 8, 22);
  const stackFbmSeed = (ctx.builderSeed + 211) >>> 0;

  const wasmTile = evalBasaltColumnsTileWasm(
    ctx,
    step,
    wrappedTs,
    tu,
    safeOct,
    amp,
    headlandCount,
    stackPeriod,
    coveBaseDepth,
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
    const headPhase = sNorm * TWO_PI * headlandCount + ctx.builderBandPhase;
    colMacroX[col] = sNorm * ctx.builderPeriodS;
    colLx[col] = sWrapM * INV_LOCAL_CELL0;
    colSx[col] = sNorm * stackPeriod;
    colCoastWave[col] = 0.22 * dsin(headPhase) + 0.11 * dcos(headPhase * 0.5 + 0.7);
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
    const sy = uM * stackScaleU;

    const hRowOff = row * TILE_HEIGHT_SAMPLES;
    const mRow = row - 1;
    const mRowOff = mRow * TILE_MATERIAL_SAMPLES;

    for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
      const macroFbm = fbm2(ctx.builderSeed, colMacroX[col] as number, macroY, ctx.builderOctaves);
      const coastWave = (colCoastWave[col] as number) + macroFbm * 0.22;
      const landCoord = absU - (0.34 + coastWave);

      const rawCliff = smoothstep(-0.04, 0.36, landCoord);
      const steppedCliff = smoothColumnarSteps(rawCliff);
      const plateauMask = smoothstep(0.32, 0.52, landCoord);

      let detailH = 0;
      let stackField = 0.35;
      if (localOct && stackOct) {
        detailH = fbm2(ctx.fbmSeed, colLx[col] as number, ly, localOct) * amp * 0.035;
        const sx = colSx[col] as number;
        const stackRidge = ridged2(ctx.ridgedSeed, sx, sy, stackOct);
        const stackFbm = fbm2(stackFbmSeed, sx, sy, stackOct) * 0.5 + 0.5;
        stackField = stackRidge * 0.58 + stackFbm * 0.42;
      }

      const offshoreBelt =
        smoothstep(-0.28, -0.06, landCoord) * (1 - smoothstep(0.02, 0.16, landCoord));
      const stackMask = smoothstep(0.56, 0.86, stackField) * offshoreBelt;
      const stackH = stackMask * (0.28 + 0.16 * stackMask) * amp;

      const seaMask = 1 - smoothstep(-0.08, 0.02, landCoord);
      const coveDepthH = coveBaseDepth * (0.45 + 0.55 * seaMask) + detailH * 0.25;
      const headlandH =
        (0.02 + steppedCliff * 0.68 + plateauMask * (0.14 + 0.12 * (macroFbm * 0.5 + 0.5))) * amp +
        detailH;

      const baseH = headlandH * (1 - seaMask) + coveDepthH * seaMask;
      const h = baseH + stackMask * Math.max(0, stackH - baseH);
      const cliffMask = rawCliff * (1 - plateauMask * 0.85);

      heights[hRowOff + col] = h;
      if (h < minH) minH = h;
      if (h > maxH) maxH = h;
      const mCol = col - 1;
      if (mRow >= 0 && mRow < TILE_MATERIAL_SAMPLES && mCol >= 0 && mCol < TILE_MATERIAL_SAMPLES) {
        material[mRowOff + mCol] = classifyBasaltMaterial(
          ctx,
          h,
          cliffMask,
          stackMask,
          plateauMask,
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

function basaltGenerateOverview(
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
      const sample = basaltSampleCoarse(ctx, sNorm, uNorm);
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

function basaltGroundFor(ctx: RingContext): Ground {
  const C = ctx.spec.circumferenceM;
  const halfW = ctx.halfWidthM;
  const evalAtAbs = (sAbsM: number, uM: number): number => {
    const sWrapM = floorMod(sAbsM, C);
    return evalBasaltSample(
      ctx,
      sWrapM,
      sWrapM / C,
      uM,
      clamp(uM * ctx.invHalfWidthM, -1, 1),
      TERRAIN_OCTAVES,
    ).heightM;
  };
  const sampleAt = (ts0: number, s: number, u: number): number =>
    basaltHeightAt(ctx, ts0, s, clamp(u, -halfW, halfW), TERRAIN_OCTAVES);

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

/** Built-in Basalt Columns pluggable world generator (`'basalt-columns-v1'`, #2219). */
export const basaltColumnsV1Generator: WorldGenerator = Object.freeze({
  id: 'basalt-columns-v1',
  label: 'Basalt Columns',
  summary:
    "Giant's Causeway coastal basalt headlands, stepped columnar cliff shelves, dramatic coastal sea-stacks, and sheltered emerald coves.",
  supportsEnds: Object.freeze(['rim', 'caps'] as const),
  heightAt: basaltHeightAt,
  materialAt: basaltMaterialAt,
  sampleCoarse: basaltSampleCoarse,
  generateTile: basaltGenerateTile,
  generateOverview: basaltGenerateOverview,
  groundFor: basaltGroundFor,
});

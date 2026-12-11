// Pluggable Glacial Icecap world generator (`'glacial-icecap-v1'`, #2219).
// Sweeping polar ice-dome plateaus, dramatic dark-granite nunatak peaks piercing the ice sheet,
// deep meltwater glacial outlet valleys, and fractured coastal ice-shelf bays (pairs with
// alpine snow-sastrugi & `?flags=alpine-spindrift`).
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
import { clamp, dhypot, dsin, smoothstep } from '@arcward/detmath';
import { fbm2, ridged2 } from '@arcward/noise';
import {
  LOCAL_CELL0_M,
  type RingContext,
  SEA_LEVEL_M,
  TERRAIN_OCTAVES,
} from '../context/ring-context.ts';
import { overviewTexelCoords } from '../overview/overview.ts';
import { assertTileLevel, octavesForLevel } from '../terrain/layers.ts';
import { evalGlacialIcecapTileWasm } from './glacial-icecap-wasm/runtime.ts';
import type { WorldGenerator } from './types.ts';

const TWO_PI = 2 * Math.PI;
const INV_TILE_BASE = 1 / TILE_BASE_M;
const INV_LOCAL_CELL0 = 1 / LOCAL_CELL0_M;
const CAPSULE_NORMAL_EPS_M = 0.25;
const CAPSULE_MAX_SWEEP_STEPS = 512;

interface IcecapEval {
  readonly heightM: number;
  readonly nunatakMask: number;
  readonly outletMask: number;
}

function icecapAmplitudeM(ctx: RingContext): number {
  const r = Number.isFinite(ctx.spec.radiusM) && ctx.spec.radiusM > 0 ? ctx.spec.radiusM : 3_259.5;
  if (ctx.spec.ends === 'caps') {
    return clamp(r * 0.038, 65, 270);
  }
  return clamp(r * 0.00062, 520, 1_150);
}

function outletValleyCountS(ctx: RingContext): number {
  return Math.max(4, Math.min(20, Math.round(ctx.builderPeriodS * 0.75)));
}

function nunatakMassifPeriodS(ctx: RingContext): number {
  // Broad massif wavelength (~2,200 m open rings, ~1,200 m closed cylinders) keeps nunatak
  // bases spanning dozens of CDLOD cells with sculpted granite shoulders instead of sub-cell
  // needle spikes, while remaining strictly integer-periodic across s = 0 / C.
  const targetWavelengthM = ctx.spec.ends === 'caps' ? 1_200 : 2_200;
  return Math.max(8, Math.round(ctx.spec.circumferenceM / targetWavelengthM));
}

function evalIcecapSample(
  ctx: RingContext,
  sWrapM: number,
  sNorm: number,
  uM: number,
  uNorm: number,
  octaves: number,
): IcecapEval {
  const amp = icecapAmplitudeM(ctx);
  const outlets = outletValleyCountS(ctx);
  const absU = Math.abs(uNorm);

  // 1. Macro polar ice-dome plateau descending toward fractured coastal ice-shelf bays at ±u.
  const macroX = sNorm * ctx.builderPeriodS;
  const macroY = uNorm * 2.4;
  const macroFbm = fbm2(ctx.builderSeed, macroX, macroY, ctx.builderOctaves);

  // Smooth central ice dome (high across |uNorm| < 0.68, calving into coastal sea-ice bays near edges).
  const domeProfile = 1 - smoothstep(0.54, 0.94, absU);
  const coastalBay = smoothstep(0.76, 0.96, absU + macroFbm * 0.14);

  // 2. Deep meltwater glacial outlet valleys cutting through the ice sheet to the coast.
  const outletWarp = 0.24 * dsin(uNorm * TWO_PI * 1.5 + ctx.builderBandPhase) + 0.25 * macroFbm;
  const outletPhase = floorMod(sNorm * outlets + outletWarp, 1);
  const outletDist = Math.abs(outletPhase - 0.5) * 2;
  const outletReach = smoothstep(0.18, 0.55, absU);
  const outletMask = (1 - smoothstep(0.06, 0.24, outletDist)) * outletReach;

  // 3. Broad-shouldered dark-granite nunatak massifs piercing cleanly through the polar ice sheet.
  const safeOct = Math.max(0, Math.min(TERRAIN_OCTAVES, Math.floor(octaves)));
  const nunatakPeriodS = nunatakMassifPeriodS(ctx);
  let snowDriftH = 0;
  let massifRidge = 0.35;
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
    snowDriftH = fbm2(ctx.fbmSeed, lx, ly, localOct) * amp * 0.08;
    const nunatakOct = {
      octaves: 1,
      lacunarity: 2 as const,
      gain: 0.5,
      firstPeriodX: nunatakPeriodS,
      firstPeriodY: 0,
    };
    const nx = sNorm * nunatakPeriodS;
    const ny = uM * (nunatakPeriodS / ctx.spec.circumferenceM);
    massifRidge = ridged2(ctx.ridgedSeed, nx, ny, nunatakOct);
  }

  // Nunataks emerge where macro highland + broad massif ridges rise above the ice-dome surface
  // with a wide smooth shoulder transition (`0.48..0.92`) preventing sub-grid needle aliasing.
  const nunatakSignal = massifRidge * 0.65 + (macroFbm * 0.5 + 0.5) * 0.35;
  const nunatakMask =
    smoothstep(0.48, 0.92, nunatakSignal) * (1 - outletMask) * (1 - coastalBay * 0.8);
  const nunatakShoulder = nunatakMask * (0.65 + 0.35 * nunatakMask);
  const nunatakSpireH = nunatakShoulder * amp * 0.44 + nunatakMask * snowDriftH * 0.4;

  // Combine domed ice plateau, dark granite nunatak spires, outlet troughs, and coastal bay shelf.
  const iceDomeH = (0.18 + 0.44 * domeProfile + macroFbm * 0.14) * amp + snowDriftH;
  const outletFloorH = -0.18 * amp + snowDriftH * 0.25;
  const bayFloorH = -0.26 * amp;

  const cutMask = Math.max(outletMask * 0.88, coastalBay);
  const heightM =
    (iceDomeH + nunatakSpireH) * (1 - cutMask) +
    (outletFloorH * (1 - coastalBay) + bayFloorH * coastalBay) * cutMask;

  return { heightM, nunatakMask, outletMask };
}

function classifyIcecapMaterial(
  ctx: RingContext,
  heightM: number,
  nunatakMask: number,
  outletMask: number,
): MaterialId {
  const ids = ctx.materialIds;
  if (heightM <= SEA_LEVEL_M) return ids.water;
  if (nunatakMask > 0.32) return ids.rock;
  if (heightM < 3.5 && outletMask > 0.25) return ids.sand;
  if (outletMask > 0.48 && heightM < 36) return ids.rock;
  return ids.snow;
}

function icecapHeightAt(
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
  return evalIcecapSample(ctx, sWrapM, sNorm, safeU, uNorm, octaves).heightM;
}

function icecapMaterialAt(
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
  const sample = evalIcecapSample(ctx, sWrapM, sNorm, safeU, uNorm, TERRAIN_OCTAVES);
  const h = heightM !== undefined && Number.isFinite(heightM) ? heightM : sample.heightM;
  return classifyIcecapMaterial(ctx, h, sample.nunatakMask, sample.outletMask);
}

function icecapSampleCoarse(ctx: RingContext, sNorm: number, uNorm: number): CoarseSample {
  const safeS = Number.isFinite(sNorm) ? floorMod(sNorm, 1) : 0;
  const safeU = Number.isFinite(uNorm) ? clamp(uNorm, -1, 1) : 0;
  const sWrapM = safeS * ctx.spec.circumferenceM;
  const uM = safeU * ctx.halfWidthM;
  const sample = evalIcecapSample(ctx, sWrapM, safeS, uM, safeU, 3);
  const material = classifyIcecapMaterial(
    ctx,
    sample.heightM,
    sample.nunatakMask,
    sample.outletMask,
  );
  const water = sample.heightM <= SEA_LEVEL_M;
  const mat = ctx.materialsById[material];
  const baseRgb = mat ? mat.baseColorRGB : ([0.88, 0.92, 0.96] as const);
  const albedo: readonly [number, number, number] = water
    ? [0.06, 0.22, 0.38]
    : material === ctx.materialIds.rock
      ? [0.22, 0.24, 0.28]
      : [clamp(baseRgb[0], 0, 1), clamp(baseRgb[1], 0, 1), clamp(baseRgb[2], 0, 1)];
  return { heightM: sample.heightM, albedo, water, material };
}

const colSNorm = new Float64Array(TILE_HEIGHT_SAMPLES);
const colMacroX = new Float64Array(TILE_HEIGHT_SAMPLES);
const colLx = new Float64Array(TILE_HEIGHT_SAMPLES);
const colNx = new Float64Array(TILE_HEIGHT_SAMPLES);

function icecapGenerateTile(ctx: RingContext, key: TileKey): TileData {
  const { level, ts, tu } = key;
  assertTileLevel(level);
  if (!Number.isSafeInteger(ts) || !Number.isSafeInteger(tu)) {
    throw new RangeError(
      `glacial-icecap-v1: tile coordinates (${ts}, ${tu}) must be safe integers`,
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

  const amp = icecapAmplitudeM(ctx);
  const outlets = outletValleyCountS(ctx);
  const nunatakPeriodS = nunatakMassifPeriodS(ctx);

  const wasmTile = evalGlacialIcecapTileWasm(
    ctx,
    step,
    wrappedTs,
    tu,
    safeOct,
    amp,
    outlets,
    nunatakPeriodS,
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
  const nunatakScaleU = nunatakPeriodS * invC;
  const bayFloorH = -0.26 * amp;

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
  const nunatakOct =
    safeOct > 0
      ? {
          octaves: 1,
          lacunarity: 2 as const,
          gain: 0.5,
          firstPeriodX: nunatakPeriodS,
          firstPeriodY: 0,
        }
      : null;

  for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
    const sWrapM = floorMod(baseSM + (col - 1) * step, c);
    const sNorm = sWrapM * invC;
    colSNorm[col] = sNorm;
    colMacroX[col] = sNorm * ctx.builderPeriodS;
    colLx[col] = sWrapM * INV_LOCAL_CELL0;
    colNx[col] = sNorm * nunatakPeriodS;
  }

  const heights = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
  const material = new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES);
  let minH = Number.POSITIVE_INFINITY;
  let maxH = Number.NEGATIVE_INFINITY;

  for (let row = 0; row < TILE_HEIGHT_SAMPLES; row++) {
    const uM = baseUM + (row - 1) * step;
    const uNorm = clamp(uM * ctx.invHalfWidthM, -1, 1);
    const absU = Math.abs(uNorm);
    const macroY = uNorm * 2.4;
    const ly = uM * INV_LOCAL_CELL0;
    const ny = uM * nunatakScaleU;
    const domeProfile = 1 - smoothstep(0.54, 0.94, absU);
    const rowOutletWarp = 0.24 * dsin(uNorm * TWO_PI * 1.5 + ctx.builderBandPhase);
    const outletReach = smoothstep(0.18, 0.55, absU);

    const hRowOff = row * TILE_HEIGHT_SAMPLES;
    const mRow = row - 1;
    const mRowOff = mRow * TILE_MATERIAL_SAMPLES;

    for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
      const sNorm = colSNorm[col] as number;
      const macroFbm = fbm2(ctx.builderSeed, colMacroX[col] as number, macroY, ctx.builderOctaves);
      const coastalBay = smoothstep(0.76, 0.96, absU + macroFbm * 0.14);
      const outletPhase = floorMod(sNorm * outlets + rowOutletWarp + 0.25 * macroFbm, 1);
      const outletDist = Math.abs(outletPhase - 0.5) * 2;
      const outletMask = (1 - smoothstep(0.06, 0.24, outletDist)) * outletReach;

      let snowDriftH = 0;
      let massifRidge = 0.35;
      if (localOct && nunatakOct) {
        const lx = colLx[col] as number;
        snowDriftH = fbm2(ctx.fbmSeed, lx, ly, localOct) * amp * 0.08;
        massifRidge = ridged2(ctx.ridgedSeed, colNx[col] as number, ny, nunatakOct);
      }

      const nunatakSignal = massifRidge * 0.65 + (macroFbm * 0.5 + 0.5) * 0.35;
      const nunatakMask =
        smoothstep(0.48, 0.92, nunatakSignal) * (1 - outletMask) * (1 - coastalBay * 0.8);
      const nunatakShoulder = nunatakMask * (0.65 + 0.35 * nunatakMask);
      const nunatakSpireH = nunatakShoulder * amp * 0.44 + nunatakMask * snowDriftH * 0.4;

      const iceDomeH = (0.18 + 0.44 * domeProfile + macroFbm * 0.14) * amp + snowDriftH;
      const outletFloorH = -0.18 * amp + snowDriftH * 0.25;
      const cutMask = Math.max(outletMask * 0.88, coastalBay);
      const h =
        (iceDomeH + nunatakSpireH) * (1 - cutMask) +
        (outletFloorH * (1 - coastalBay) + bayFloorH * coastalBay) * cutMask;

      heights[hRowOff + col] = h;
      if (h < minH) minH = h;
      if (h > maxH) maxH = h;
      const mCol = col - 1;
      if (mRow >= 0 && mRow < TILE_MATERIAL_SAMPLES && mCol >= 0 && mCol < TILE_MATERIAL_SAMPLES) {
        material[mRowOff + mCol] = classifyIcecapMaterial(ctx, h, nunatakMask, outletMask);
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

function icecapGenerateOverview(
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
      const sample = icecapSampleCoarse(ctx, sNorm, uNorm);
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

function icecapGroundFor(ctx: RingContext): Ground {
  const C = ctx.spec.circumferenceM;
  const halfW = ctx.halfWidthM;
  const evalAtAbs = (sAbsM: number, uM: number): number => {
    const sWrapM = floorMod(sAbsM, C);
    return evalIcecapSample(
      ctx,
      sWrapM,
      sWrapM / C,
      uM,
      clamp(uM * ctx.invHalfWidthM, -1, 1),
      TERRAIN_OCTAVES,
    ).heightM;
  };
  const sampleAt = (ts0: number, s: number, u: number): number =>
    icecapHeightAt(ctx, ts0, s, clamp(u, -halfW, halfW), TERRAIN_OCTAVES);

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

/** Built-in Glacial Icecap pluggable world generator (`'glacial-icecap-v1'`, #2219). */
export const glacialIcecapV1Generator: WorldGenerator = Object.freeze({
  id: 'glacial-icecap-v1',
  label: 'Glacial Icecap',
  summary:
    'Sweeping polar ice-dome plateaus, dark-granite nunatak peaks, deep meltwater glacial outlet valleys, and fractured coastal ice-shelf bays.',
  supportsEnds: Object.freeze(['rim', 'caps'] as const),
  heightAt: icecapHeightAt,
  materialAt: icecapMaterialAt,
  sampleCoarse: icecapSampleCoarse,
  generateTile: icecapGenerateTile,
  generateOverview: icecapGenerateOverview,
  groundFor: icecapGroundFor,
});

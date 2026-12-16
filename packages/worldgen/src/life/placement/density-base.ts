// Hoisted single-province base height, WASM combine, and dx base-height pair helper (#6903).
import { TILE_BASE_M } from '@arcward/core';
import { clamp, dsin } from '@arcward/detmath';
import { fbm2, ridged2 } from '@arcward/noise';
import {
  BUILDER_HEIGHT_SCALE_M,
  createProvinceBlend,
  evalBuilderRowTerms,
  LOCAL_CELL0_M,
  LOCAL_TILES_PER_CELL0,
  PROVINCE_U_CELLS,
  type ProvinceBlend,
  type ProvinceStyleEntry,
  type RingContext,
  sampleProvinceInto,
  TERRACE_STRENGTH,
  TERRAIN_OCTAVES,
} from '../../context/ring-context.ts';
import {
  evalBaseHeightNormalised,
  evalCoarseBaseAtHoisted,
  evalRimScale,
} from '../../terrain/layers.ts';
import { evalActiveProvinceInto, type TileProvinceBounds } from './density-province.ts';
import type { PlacementNoiseKernel } from './wasm/runtime.ts';

const INV_TILE_BASE = 1 / TILE_BASE_M;
const INV_LOCAL_TILES = 1 / LOCAL_TILES_PER_CELL0;
const INV_LOCAL_CELL0 = 1 / LOCAL_CELL0_M;
const TWO_PI = 2 * Math.PI;
const INV_TWO_PI = 1 / TWO_PI;
const RIM_BASE_HEIGHT_M = 2600;
const RIM_MOD_HEIGHT_M = 600;

export const rowBuilder = { yB: 0, bands: 0 };

/**
 * Bit-exact single-province evaluation of `evalBaseHeightNormalised(..., TERRAIN_OCTAVES)` with
 * row-invariant builder/rim terms hoisted across `(nS, u)` and `(nS+-1, u)`.
 */
export function evalBaseHeightSingleProvHoisted(
  ctx: RingContext,
  ts0: number,
  s: number,
  yB: number,
  bands: number,
  rimScale: number,
  yL: number,
  amp: number,
  ridgeW: number,
  terraceStepM: number,
): number {
  const tilePosS = ts0 + s * INV_TILE_BASE;
  let sNorm = tilePosS * ctx.invTilesAround0;
  if (sNorm >= 1) sNorm = 0;
  const coarseH = evalCoarseBaseAtHoisted(ctx, sNorm * ctx.builderPeriodS, yB, bands, rimScale);
  let xL = tilePosS * INV_LOCAL_TILES;
  if (xL >= ctx.localPeriodS) xL = 0;

  if (terraceStepM <= 0) {
    const fbmVal = fbm2(ctx.fbmSeed, xL, yL, ctx.localOctaves, 0, TERRAIN_OCTAVES);
    const ridgedVal =
      ridgeW > 0 ? ridged2(ctx.ridgedSeed, xL, yL, ctx.localOctaves, 0, TERRAIN_OCTAVES) : 0;
    return coarseH + amp * ((1 - ridgeW) * fbmVal + ridgeW * ridgedVal);
  }

  const fbm0 = fbm2(ctx.fbmSeed, xL, yL, ctx.localOctaves, 0, 1);
  const ridged0 = ridgeW > 0 ? ridged2(ctx.ridgedSeed, xL, yL, ctx.localOctaves, 0, 1) : 0;
  const baseH = coarseH + amp * ((1 - ridgeW) * fbm0 + ridgeW * ridged0);
  const terraceDelta =
    -TERRACE_STRENGTH * (terraceStepM * INV_TWO_PI) * dsin((TWO_PI * baseH) / terraceStepM);
  const fbmRest = fbm2(ctx.fbmSeed, xL, yL, ctx.localOctaves, 1, TERRAIN_OCTAVES);
  const ridgedRest =
    ridgeW > 0 ? ridged2(ctx.ridgedSeed, xL, yL, ctx.localOctaves, 1, TERRAIN_OCTAVES) : 0;
  return baseH + terraceDelta + amp * ((1 - ridgeW) * fbmRest + ridgeW * ridgedRest);
}

export function evalBaseHeightSingleProvAtU(
  ctx: RingContext,
  xB: number,
  xL: number,
  u: number,
  amp: number,
  ridgeW: number,
  terraceStepM: number,
): number {
  const uNorm = u * ctx.invHalfWidthM;
  const uAbs = uNorm < 0 ? -uNorm : uNorm;
  evalBuilderRowTerms(ctx.builderSkew, ctx.builderBandPhase, ctx.builderBandAmp, uNorm, rowBuilder);
  const coarseH = evalCoarseBaseAtHoisted(
    ctx,
    xB,
    rowBuilder.yB,
    rowBuilder.bands,
    evalRimScale(uAbs),
  );
  const yL = u * INV_LOCAL_CELL0;

  if (terraceStepM <= 0) {
    const fbmVal = fbm2(ctx.fbmSeed, xL, yL, ctx.localOctaves, 0, TERRAIN_OCTAVES);
    const ridgedVal =
      ridgeW > 0 ? ridged2(ctx.ridgedSeed, xL, yL, ctx.localOctaves, 0, TERRAIN_OCTAVES) : 0;
    return coarseH + amp * ((1 - ridgeW) * fbmVal + ridgeW * ridgedVal);
  }

  const fbm0 = fbm2(ctx.fbmSeed, xL, yL, ctx.localOctaves, 0, 1);
  const ridged0 = ridgeW > 0 ? ridged2(ctx.ridgedSeed, xL, yL, ctx.localOctaves, 0, 1) : 0;
  const baseH = coarseH + amp * ((1 - ridgeW) * fbm0 + ridgeW * ridged0);
  const terraceDelta =
    -TERRACE_STRENGTH * (terraceStepM * INV_TWO_PI) * dsin((TWO_PI * baseH) / terraceStepM);
  const fbmRest = fbm2(ctx.fbmSeed, xL, yL, ctx.localOctaves, 1, TERRAIN_OCTAVES);
  const ridgedRest =
    ridgeW > 0 ? ridged2(ctx.ridgedSeed, xL, yL, ctx.localOctaves, 1, TERRAIN_OCTAVES) : 0;
  return baseH + terraceDelta + amp * ((1 - ridgeW) * fbmRest + ridgeW * ridgedRest);
}

/**
 * Combine WASM-evaluated `(builderFbm, fbm, ridged[, fbmRest, ridgedRest])` with hoisted
 * `bands`/`rimScale` and province blend `(amp, ridgeW, terrace)` identically to
 * `evalBaseHeightNormalised(..., TERRAIN_OCTAVES)`.
 */
export function combineWasmBaseHeight(
  ctx: RingContext,
  out: Float64Array,
  off: number,
  bands: number,
  rimScale: number,
  amp: number,
  ridgeW: number,
  hasTerrace: boolean,
  singleTerraceStep: number,
  blend: ProvinceBlend | null,
): number {
  const builderRaw = (out[off] as number) + bands;
  const macroH = (builderRaw - ctx.builderSeaOffset) * BUILDER_HEIGHT_SCALE_M;
  const coarseH =
    rimScale === 0
      ? macroH
      : macroH + rimScale * (RIM_BASE_HEIGHT_M + RIM_MOD_HEIGHT_M * clamp(builderRaw, -1, 1));
  const fbm0 = out[off + 1] as number;
  const ridged0 = ridgeW > 0 ? (out[off + 2] as number) : 0;
  if (!hasTerrace) {
    return coarseH + amp * ((1 - ridgeW) * fbm0 + ridgeW * ridged0);
  }
  const baseH = coarseH + amp * ((1 - ridgeW) * fbm0 + ridgeW * ridged0);
  let terraceDelta = 0;
  if (blend === null) {
    terraceDelta =
      -TERRACE_STRENGTH *
      (singleTerraceStep * INV_TWO_PI) *
      dsin((TWO_PI * baseH) / singleTerraceStep);
  } else {
    const styles = ctx.provinceStyles;
    const count = blend.count;
    const weights = blend.weights;
    const styleIndices = blend.styleIndices;
    for (let i = 0; i < count; i++) {
      const step = (styles[styleIndices[i] as number] as ProvinceStyleEntry).terraceStepM;
      if (step > 0) {
        const w = weights[i] as number;
        terraceDelta +=
          w * (-TERRACE_STRENGTH * (step * INV_TWO_PI) * dsin((TWO_PI * baseH) / step));
      }
    }
  }
  const fbmRest = out[off + 3] as number;
  const ridgedRest = ridgeW > 0 ? (out[off + 4] as number) : 0;
  return baseH + terraceDelta + amp * ((1 - ridgeW) * fbmRest + ridgeW * ridgedRest);
}

export function blendHasTerrace(ctx: RingContext, blend: ProvinceBlend): boolean {
  const styles = ctx.provinceStyles;
  const count = blend.count;
  const styleIndices = blend.styleIndices;
  for (let i = 0; i < count; i++) {
    if ((styles[styleIndices[i] as number] as ProvinceStyleEntry).terraceStepM > 0) return true;
  }
  return false;
}

export const rowBuilderP = { yB: 0, bands: 0 };
export const rowBuilderM = { yB: 0, bands: 0 };
export const scratchBlendP: ProvinceBlend = createProvinceBlend();
export const scratchBlendM: ProvinceBlend = createProvinceBlend();

export const pairBaseOut = { p: 0, m: 0 };

/** Evaluates +/-1 m `s` neighbor base heights into `pairBaseOut.{p, m}`. */
export function evalDxPairBase(
  ctx: RingContext,
  wasm: PlacementNoiseKernel | null,
  bounds: TileProvinceBounds | undefined,
  useSingle: boolean,
  useActive: boolean,
  tsP: number,
  sP: number,
  tsM: number,
  sM: number,
  u: number,
  uNorm: number,
  rowYB: number,
  rowBands: number,
  rowRimScale: number,
  rowYL: number,
  spAmp: number,
  spRidgeW: number,
  centerHasTerrace: boolean,
  spTerraceStep: number,
  doRidgedWasm: number,
): void {
  let bP: number;
  let bM: number;
  if (wasm) {
    const tilePosSP = tsP + sP * INV_TILE_BASE;
    let sNormP = tilePosSP * ctx.invTilesAround0;
    if (sNormP >= 1) sNormP = 0;
    let xLP = tilePosSP * INV_LOCAL_TILES;
    if (xLP >= ctx.localPeriodS) xLP = 0;
    const xBP = sNormP * ctx.builderPeriodS;

    const tilePosSM = tsM + sM * INV_TILE_BASE;
    let sNormM = tilePosSM * ctx.invTilesAround0;
    if (sNormM >= 1) sNormM = 0;
    let xLM = tilePosSM * INV_LOCAL_TILES;
    if (xLM >= ctx.localPeriodS) xLM = 0;
    const xBM = sNormM * ctx.builderPeriodS;

    if (useSingle) {
      wasm.evalDxPair(
        xLP,
        xLM,
        xBP,
        xBM,
        ctx.localPeriodS,
        ctx.builderPeriodS,
        doRidgedWasm,
        centerHasTerrace ? 1 : 0,
      );
      bP = combineWasmBaseHeight(
        ctx,
        wasm.out,
        0,
        rowBands,
        rowRimScale,
        spAmp,
        spRidgeW,
        centerHasTerrace,
        spTerraceStep,
        null,
      );
      bM = combineWasmBaseHeight(
        ctx,
        wasm.out,
        5,
        rowBands,
        rowRimScale,
        spAmp,
        spRidgeW,
        centerHasTerrace,
        spTerraceStep,
        null,
      );
    } else {
      const yP = uNorm * (PROVINCE_U_CELLS * 0.5);
      if (useActive && bounds) {
        let xPP = sNormP * ctx.provincePeriodS;
        let xPM = sNormM * ctx.provincePeriodS;
        if (bounds.activeWrap) {
          const halfP = ctx.provincePeriodS * 0.5;
          const cx = bounds.activeCenterX;
          if (xPP - cx > halfP) xPP -= ctx.provincePeriodS;
          else if (xPP - cx < -halfP) xPP += ctx.provincePeriodS;
          if (xPM - cx > halfP) xPM -= ctx.provincePeriodS;
          else if (xPM - cx < -halfP) xPM += ctx.provincePeriodS;
        }
        evalActiveProvinceInto(bounds, xPP, yP, scratchBlendP);
        evalActiveProvinceInto(bounds, xPM, yP, scratchBlendM);
      } else {
        sampleProvinceInto(ctx, sNormP, uNorm, scratchBlendP);
        sampleProvinceInto(ctx, sNormM, uNorm, scratchBlendM);
      }
      const terP =
        !useActive || bounds?.activeAnyTerrace ? blendHasTerrace(ctx, scratchBlendP) : false;
      const terM =
        !useActive || bounds?.activeAnyTerrace ? blendHasTerrace(ctx, scratchBlendM) : false;
      if (terP === terM) {
        wasm.evalDxPair(
          xLP,
          xLM,
          xBP,
          xBM,
          ctx.localPeriodS,
          ctx.builderPeriodS,
          doRidgedWasm,
          terP ? 1 : 0,
        );
        bP = combineWasmBaseHeight(
          ctx,
          wasm.out,
          0,
          rowBands,
          rowRimScale,
          scratchBlendP.heightAmplitudeM,
          scratchBlendP.ridgeWeight,
          terP,
          0,
          scratchBlendP,
        );
        bM = combineWasmBaseHeight(
          ctx,
          wasm.out,
          5,
          rowBands,
          rowRimScale,
          scratchBlendM.heightAmplitudeM,
          scratchBlendM.ridgeWeight,
          terM,
          0,
          scratchBlendM,
        );
      } else {
        bP = evalBaseHeightNormalised(ctx, tsP, sP, u, TERRAIN_OCTAVES);
        bM = evalBaseHeightNormalised(ctx, tsM, sM, u, TERRAIN_OCTAVES);
      }
    }
  } else if (useSingle) {
    bP = evalBaseHeightSingleProvHoisted(
      ctx,
      tsP,
      sP,
      rowYB,
      rowBands,
      rowRimScale,
      rowYL,
      spAmp,
      spRidgeW,
      spTerraceStep,
    );
    bM = evalBaseHeightSingleProvHoisted(
      ctx,
      tsM,
      sM,
      rowYB,
      rowBands,
      rowRimScale,
      rowYL,
      spAmp,
      spRidgeW,
      spTerraceStep,
    );
  } else {
    bP = evalBaseHeightNormalised(ctx, tsP, sP, u, TERRAIN_OCTAVES);
    bM = evalBaseHeightNormalised(ctx, tsM, sM, u, TERRAIN_OCTAVES);
  }
  pairBaseOut.p = bP;
  pairBaseOut.m = bM;
}

/** Evaluates +/-1 m `u` neighbor base heights into `pairBaseOut.{p, m}`. */
export function evalDyPairBase(
  ctx: RingContext,
  wasm: PlacementNoiseKernel | null,
  bounds: TileProvinceBounds | undefined,
  useSingle: boolean,
  useActive: boolean,
  nTs0: number,
  nS: number,
  uP: number,
  uM: number,
  sNorm: number,
  centerXB: number,
  centerXL: number,
  spAmp: number,
  spRidgeW: number,
  centerHasTerrace: boolean,
  spTerraceStep: number,
  doRidgedWasm: number,
): void {
  let bPU: number;
  let bMU: number;
  if (wasm) {
    const uNormP = uP * ctx.invHalfWidthM;
    const uNormM = uM * ctx.invHalfWidthM;
    evalBuilderRowTerms(
      ctx.builderSkew,
      ctx.builderBandPhase,
      ctx.builderBandAmp,
      uNormP,
      rowBuilderP,
    );
    evalBuilderRowTerms(
      ctx.builderSkew,
      ctx.builderBandPhase,
      ctx.builderBandAmp,
      uNormM,
      rowBuilderM,
    );
    const rimP = evalRimScale(uNormP < 0 ? -uNormP : uNormP);
    const rimM = evalRimScale(uNormM < 0 ? -uNormM : uNormM);
    const yLP = uP * INV_LOCAL_CELL0;
    const yLM = uM * INV_LOCAL_CELL0;

    if (useSingle) {
      wasm.evalDyPair(
        yLP,
        yLM,
        rowBuilderP.yB,
        rowBuilderM.yB,
        doRidgedWasm,
        centerHasTerrace ? 1 : 0,
      );
      bPU = combineWasmBaseHeight(
        ctx,
        wasm.out,
        0,
        rowBuilderP.bands,
        rimP,
        spAmp,
        spRidgeW,
        centerHasTerrace,
        spTerraceStep,
        null,
      );
      bMU = combineWasmBaseHeight(
        ctx,
        wasm.out,
        5,
        rowBuilderM.bands,
        rimM,
        spAmp,
        spRidgeW,
        centerHasTerrace,
        spTerraceStep,
        null,
      );
    } else {
      const xP = sNorm * ctx.provincePeriodS;
      const yScale = PROVINCE_U_CELLS * 0.5;
      if (useActive && bounds) {
        evalActiveProvinceInto(bounds, xP, uNormP * yScale, scratchBlendP);
        evalActiveProvinceInto(bounds, xP, uNormM * yScale, scratchBlendM);
      } else {
        sampleProvinceInto(ctx, sNorm, uNormP, scratchBlendP);
        sampleProvinceInto(ctx, sNorm, uNormM, scratchBlendM);
      }
      const terP =
        !useActive || bounds?.activeAnyTerrace ? blendHasTerrace(ctx, scratchBlendP) : false;
      const terM =
        !useActive || bounds?.activeAnyTerrace ? blendHasTerrace(ctx, scratchBlendM) : false;
      if (terP === terM) {
        wasm.evalDyPair(yLP, yLM, rowBuilderP.yB, rowBuilderM.yB, doRidgedWasm, terP ? 1 : 0);
        bPU = combineWasmBaseHeight(
          ctx,
          wasm.out,
          0,
          rowBuilderP.bands,
          rimP,
          scratchBlendP.heightAmplitudeM,
          scratchBlendP.ridgeWeight,
          terP,
          0,
          scratchBlendP,
        );
        bMU = combineWasmBaseHeight(
          ctx,
          wasm.out,
          5,
          rowBuilderM.bands,
          rimM,
          scratchBlendM.heightAmplitudeM,
          scratchBlendM.ridgeWeight,
          terM,
          0,
          scratchBlendM,
        );
      } else {
        bPU = evalBaseHeightNormalised(ctx, nTs0, nS, uP, TERRAIN_OCTAVES);
        bMU = evalBaseHeightNormalised(ctx, nTs0, nS, uM, TERRAIN_OCTAVES);
      }
    }
  } else if (useSingle) {
    bPU = evalBaseHeightSingleProvAtU(ctx, centerXB, centerXL, uP, spAmp, spRidgeW, spTerraceStep);
    bMU = evalBaseHeightSingleProvAtU(ctx, centerXB, centerXL, uM, spAmp, spRidgeW, spTerraceStep);
  } else {
    bPU = evalBaseHeightNormalised(ctx, nTs0, nS, uP, TERRAIN_OCTAVES);
    bMU = evalBaseHeightNormalised(ctx, nTs0, nS, uM, TERRAIN_OCTAVES);
  }
  pairBaseOut.p = bPU;
  pairBaseOut.m = bMU;
}

// Pass-2 cell terrain probability & slope-stencil evaluator (#6903).
import { TILE_BASE_M } from '@arcward/core';
import { clamp, smoothstep } from '@arcward/detmath';
import {
  createProvinceBlend,
  evalBuilderRowTerms,
  LOCAL_CELL0_M,
  LOCAL_TILES_PER_CELL0,
  PROVINCE_U_CELLS,
  type ProvinceStyleEntry,
  type RingContext,
  sampleProvinceInto,
  TERRAIN_OCTAVES,
} from '../../context/ring-context.ts';
import { resolveNonDefaultGenerator } from '../../generators/dispatch.ts';
import { classifyMaterial, evalBaseHeightNormalised, evalRimScale } from '../../terrain/layers.ts';
import { resolveTerrainVersion } from '../../terrain/v2.ts';
import { type CarveSet, carveInSet, carvePoint, emptyWaterInfo } from '../../water/carve/valley.ts';
import type { LifePass2Kernel } from '../wasm/runtime.ts';
import {
  blendHasTerrace,
  combineWasmBaseHeight,
  evalBaseHeightSingleProvAtU,
  evalBaseHeightSingleProvHoisted,
  evalDxPairBase,
  evalDyPairBase,
  pairBaseOut,
  rowBuilder,
} from './density-base.ts';
import { ensureLifePass2RingParams, evalCustomGeneratorTerrainProb } from './density-batch.ts';
import {
  evalCarveFast,
  GULLY_STENCIL_BAND_HALF_M,
  isOutsideSingleCellGullyBand,
  type TileCarveFast,
} from './density-carve.ts';
import {
  type CompiledPlantSpecies,
  getPlantContext,
  materialCoverFactor,
} from './density-context.ts';
import { evalActiveProvinceInto, type TileProvinceBounds } from './density-province.ts';
import { isOptionBPhaseInWindow } from './profiles.ts';
import { applySlopeRidgeEmbed } from './slope-embed.ts';
import type { PlacementNoiseKernel } from './wasm/runtime.ts';

const INV_TILE_BASE = 1 / TILE_BASE_M;
const INV_LOCAL_TILES = 1 / LOCAL_TILES_PER_CELL0;
const INV_LOCAL_CELL0 = 1 / LOCAL_CELL0_M;
const evalScratchBlend = createProvinceBlend();
const plantWater = emptyWaterInfo();

export function evalCellTerrainProb(
  ctx: RingContext,
  sp: CompiledPlantSpecies,
  nTs0: number,
  nS: number,
  u: number,
  uAbs: number,
  uAccept: number,
  preWeight: number,
  preCover: number,
  carveSet?: CarveSet,
  bounds?: TileProvinceBounds,
  kernel?: PlacementNoiseKernel | null,
  carveFast?: TileCarveFast,
  pass2Kernel: LifePass2Kernel | null = null,
): number {
  if (ctx.spec.ends === 'caps') {
    const optBands = getPlantContext(ctx).optionBBandPairs;
    if (optBands > 0) {
      let optSNorm = (nTs0 + nS * INV_TILE_BASE) * ctx.invTilesAround0;
      if (optSNorm >= 1) optSNorm = 0;
      if (isOptionBPhaseInWindow(optSNorm, optBands)) return -1;
    }
  }
  const customGen = resolveNonDefaultGenerator(ctx.spec);
  if (customGen !== null) {
    return evalCustomGeneratorTerrainProb(
      ctx,
      customGen,
      getPlantContext(ctx).generatorProfile,
      sp,
      nTs0,
      nS,
      u,
      uAccept,
      preWeight,
      preCover,
    );
  }
  const pass2 = pass2Kernel;
  if (pass2) {
    ensureLifePass2RingParams(ctx, pass2);
    pass2.ensureSpeciesParams(
      ctx.ringKey,
      sp.index,
      sp.altMinM,
      sp.altMaxM,
      sp.altEdgeM,
      sp.data.waterAffinity,
      sp.slopeMaxRise,
      sp.allowedMatMask,
    );
  }
  const interiorS = nS >= 1 && nS < TILE_BASE_M - 1;
  const sAbs = nTs0 * TILE_BASE_M + nS;
  const isV2 = resolveTerrainVersion(ctx) === 2;
  let singleStyle = !isV2 && bounds ? bounds.singleStyle : -1;
  let useSingle = singleStyle >= 0;
  const useActive = Boolean(bounds?.activeExact);
  const wasm = isV2 ? null : (kernel ?? null);

  let spAmp = 0;
  let spRidgeW = 0;
  let spTerraceStep = 0;
  let centerHasTerrace = false;
  let doRidgedWasm = 1;
  let rowYB = 0;
  let rowBands = 0;
  let rowRimScale = 0;
  let rowYL = 0;
  let centerXB = 0;
  let centerXL = 0;

  const uNorm = u * ctx.invHalfWidthM;
  const tilePosS = nTs0 + nS * INV_TILE_BASE;
  let sNorm = tilePosS * ctx.invTilesAround0;
  if (sNorm >= 1) sNorm = 0;

  // On border tiles, promote candidates well inside one province's interior (>= 1 m stencil
  // margin from the blend zone) to the single-province fast path so dx/dy skip Voronoi evals
  // and non-ridged provinces skip the 12 ridged noise octaves.
  let centerBlendReady = false;
  if (!isV2 && !useSingle && useActive && bounds) {
    const candSingle = evalActiveProvinceInto(
      bounds,
      sNorm * ctx.provincePeriodS,
      uNorm * (PROVINCE_U_CELLS * 0.5),
      evalScratchBlend,
    );
    centerBlendReady = true;
    if (candSingle >= 0) {
      singleStyle = candSingle;
      useSingle = true;
    }
  }

  let baseCenter: number;
  if (wasm) {
    evalBuilderRowTerms(
      ctx.builderSkew,
      ctx.builderBandPhase,
      ctx.builderBandAmp,
      uNorm,
      rowBuilder,
    );
    rowYB = rowBuilder.yB;
    rowBands = rowBuilder.bands;
    rowRimScale = evalRimScale(uAbs);
    rowYL = u * INV_LOCAL_CELL0;
    centerXB = sNorm * ctx.builderPeriodS;
    centerXL = tilePosS * INV_LOCAL_TILES;
    if (centerXL >= ctx.localPeriodS) centerXL = 0;

    if (useSingle) {
      const entry = ctx.provinceStyles[singleStyle] as ProvinceStyleEntry;
      spAmp = entry.heightAmplitudeM;
      spRidgeW = entry.ridgeWeight;
      spTerraceStep = entry.terraceStepM;
      centerHasTerrace = spTerraceStep > 0;
      doRidgedWasm = spRidgeW > 0 ? 1 : 0;
    } else {
      if (!centerBlendReady) {
        sampleProvinceInto(ctx, sNorm, uNorm, evalScratchBlend);
      }
      doRidgedWasm = useActive && bounds ? (bounds.activeAnyRidge ? 1 : 0) : 1;
      centerHasTerrace =
        !useActive || bounds?.activeAnyTerrace ? blendHasTerrace(ctx, evalScratchBlend) : false;
      spAmp = evalScratchBlend.heightAmplitudeM;
      spRidgeW = evalScratchBlend.ridgeWeight;
    }

    wasm.evalCenter(
      centerXL,
      rowYL,
      centerXB,
      rowYB,
      ctx.localPeriodS,
      ctx.builderPeriodS,
      doRidgedWasm,
      centerHasTerrace ? 1 : 0,
    );
    baseCenter = combineWasmBaseHeight(
      ctx,
      wasm.out,
      0,
      rowBands,
      rowRimScale,
      spAmp,
      spRidgeW,
      centerHasTerrace,
      spTerraceStep,
      useSingle ? null : evalScratchBlend,
    );
  } else if (useSingle) {
    const entry = ctx.provinceStyles[singleStyle] as ProvinceStyleEntry;
    spAmp = entry.heightAmplitudeM;
    spRidgeW = entry.ridgeWeight;
    spTerraceStep = entry.terraceStepM;
    evalBuilderRowTerms(
      ctx.builderSkew,
      ctx.builderBandPhase,
      ctx.builderBandAmp,
      uNorm,
      rowBuilder,
    );
    rowYB = rowBuilder.yB;
    rowBands = rowBuilder.bands;
    rowRimScale = evalRimScale(uAbs);
    rowYL = u * INV_LOCAL_CELL0;
    centerXB = sNorm * ctx.builderPeriodS;
    centerXL = tilePosS * INV_LOCAL_TILES;
    if (centerXL >= ctx.localPeriodS) centerXL = 0;
    baseCenter = evalBaseHeightSingleProvHoisted(
      ctx,
      nTs0,
      nS,
      rowYB,
      rowBands,
      rowRimScale,
      rowYL,
      spAmp,
      spRidgeW,
      spTerraceStep,
    );
  } else {
    baseCenter = evalBaseHeightNormalised(ctx, nTs0, nS, u, TERRAIN_OCTAVES);
  }

  const useFastCarve = carveFast !== undefined && carveFast.mode !== 0;
  let stencilNoGully = false;
  let h: number;
  let surfaceM: number;
  if (useFastCarve) {
    if (carveFast.mode === 1) {
      h = baseCenter;
      stencilNoGully = true;
    } else if (
      carveFast.mode === 2 &&
      isOutsideSingleCellGullyBand(carveFast, sAbs, u, GULLY_STENCIL_BAND_HALF_M, pass2)
    ) {
      h = baseCenter;
      stencilNoGully = true;
    } else {
      h = evalCarveFast(carveFast, sAbs, u, baseCenter);
    }
    if (h <= ctx.waterLevelM || h < sp.altMinM || h > sp.altMaxM) return -1;
    surfaceM = Number.NaN;
  } else {
    h = carveSet
      ? carveInSet(carveSet, sAbs, u, baseCenter, true, plantWater)
      : carvePoint(ctx, nTs0, nS, u, baseCenter, true, plantWater);
    if (h <= ctx.waterLevelM || h < sp.altMinM || h > sp.altMaxM) return -1;
    surfaceM = plantWater.surfaceM;
    if (h < surfaceM) return -1;
  }

  let coverAltFactor = 0;
  let shoreFactor = 0;
  let spAltFade = 1;
  let affinityFactor = 0;
  let snowLineM = 1100;
  let bestMatForH = 0;
  let baseCovAfterH = 0;
  let baseProbAfterH = 0;
  const ids = ctx.materialIds;

  if (pass2) {
    if (pass2.evalPostH(h, uAbs, uAccept, preWeight, preCover) === 0) return -1;
  } else {
    coverAltFactor = h <= 1400 ? 1 : 1 - smoothstep(1400, 2100, h);
    if (coverAltFactor <= 0) return -1;
    shoreFactor = h >= 6 ? 1 : 0.55 + 0.45 * smoothstep(0, 6, h);
    if (sp.altEdgeM > 0) {
      const lowEnd = sp.altMinM + sp.altEdgeM;
      const highStart = sp.altMaxM - sp.altEdgeM;
      if (h < lowEnd || h > highStart) {
        spAltFade =
          (h < lowEnd ? smoothstep(sp.altMinM, lowEnd, h) : 1) *
          (h > highStart ? 1 - smoothstep(highStart, sp.altMaxM, h) : 1);
      }
    }
    const wetness =
      (h < 60 ? (1 - smoothstep(0, 60, h)) * 0.9 : 0) -
      (h > 350 ? smoothstep(350, 1400, h) * 0.85 : 0);
    const affDiff = wetness - sp.data.waterAffinity;
    const affMatch = clamp(1 - (affDiff < 0 ? -affDiff : affDiff) * 0.5, 0, 1);
    affinityFactor = 0.65 + 0.55 * affMatch;

    if (h >= 650 && uAbs > 0.75) {
      snowLineM = 1100 - 450 * smoothstep(0.75, 1.0, uAbs);
    }
    if (h >= snowLineM && sp.allowedMat[ids.snow] !== 0) {
      const c = materialCoverFactor(ctx, ids.snow);
      if (c > bestMatForH) bestMatForH = c;
    }
    if (sp.allowedMat[ids.rock] !== 0) {
      const c = materialCoverFactor(ctx, ids.rock);
      if (c > bestMatForH) bestMatForH = c;
    }
    if (h < 700) {
      if (h <= 18 && sp.allowedMat[ids.sand] !== 0) {
        const c = materialCoverFactor(ctx, ids.sand);
        if (c > bestMatForH) bestMatForH = c;
      }
      if (sp.allowedMat[ids.grass] !== 0) {
        const c = materialCoverFactor(ctx, ids.grass);
        if (c > bestMatForH) bestMatForH = c;
      }
    }
    if (bestMatForH <= 0) return -1;

    baseCovAfterH = preCover * coverAltFactor * shoreFactor;
    baseProbAfterH = preWeight * spAltFade * affinityFactor;
    const upperAfterH = baseProbAfterH * Math.min(1, baseCovAfterH * bestMatForH);
    if (uAccept >= upperAfterH) return -1;
  }

  // Evaluate dhds first: since slope >= |dhds|, we can reject steep cliffs or low-slope-cover cells
  // before evaluating dhdu.
  let tsP = nTs0;
  let sP = nS + 1;
  let tsM = nTs0;
  let sM = nS - 1;
  if (!interiorS) {
    if (sP >= TILE_BASE_M) {
      sP -= TILE_BASE_M;
      tsP += 1;
      if (tsP >= ctx.tilesAround0) tsP = 0;
    }
    if (sM < 0) {
      sM += TILE_BASE_M;
      tsM -= 1;
      if (tsM < 0) tsM = ctx.tilesAround0 - 1;
    }
  }

  let bP: number;
  let bM: number;
  if (wasm) {
    evalDxPairBase(
      ctx,
      wasm,
      bounds,
      useSingle,
      useActive,
      tsP,
      sP,
      tsM,
      sM,
      u,
      uNorm,
      rowYB,
      rowBands,
      rowRimScale,
      rowYL,
      spAmp,
      spRidgeW,
      centerHasTerrace,
      spTerraceStep,
      doRidgedWasm,
    );
    bP = pairBaseOut.p;
    bM = pairBaseOut.m;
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

  const sAbsP = interiorS ? sAbs + 1 : tsP * TILE_BASE_M + sP;
  const sAbsM = interiorS ? sAbs - 1 : tsM * TILE_BASE_M + sM;
  const hPlusS = stencilNoGully
    ? bP
    : useFastCarve
      ? evalCarveFast(carveFast, sAbsP, u, bP)
      : carveSet
        ? carveInSet(carveSet, sAbsP, u, bP, true, null)
        : carvePoint(ctx, tsP, sP, u, bP, true, null);
  const hMinusS = stencilNoGully
    ? bM
    : useFastCarve
      ? evalCarveFast(carveFast, sAbsM, u, bM)
      : carveSet
        ? carveInSet(carveSet, sAbsM, u, bM, true, null)
        : carvePoint(ctx, tsM, sM, u, bM, true, null);
  let dhds = 0;
  if (pass2) {
    if (pass2.evalDhdsUpper(hPlusS, hMinusS, h, uAccept) === 0) return -1;
  } else {
    dhds = (hPlusS - hMinusS) * 0.5;
    const absDhds = dhds < 0 ? -dhds : dhds;
    if (absDhds > sp.slopeMaxRise) return -1;

    if (absDhds > 0.35 || sp.slopeMaxRise > 0) {
      const covSlopeUB = absDhds <= 0.45 ? 1 : 1 - smoothstep(0.45, 1.15, absDhds);
      const spSlopeUB =
        absDhds <= sp.slopeMaxRise * 0.85
          ? 1
          : 1 - smoothstep(sp.slopeMaxRise * 0.85, sp.slopeMaxRise, absDhds);
      let matUB = bestMatForH;
      if (absDhds >= 0.55) {
        matUB = 0;
        if (h >= snowLineM && sp.allowedMat[ids.snow] !== 0) {
          const c = materialCoverFactor(ctx, ids.snow);
          if (c > matUB) matUB = c;
        }
        if (sp.allowedMat[ids.rock] !== 0) {
          const c = materialCoverFactor(ctx, ids.rock);
          if (c > matUB) matUB = c;
        }
      } else if (absDhds >= 0.35 && h <= 18 && bestMatForH === materialCoverFactor(ctx, ids.sand)) {
        matUB = sp.allowedMat[ids.rock] !== 0 ? materialCoverFactor(ctx, ids.rock) : 0;
        if (sp.allowedMat[ids.grass] !== 0) {
          const gc = materialCoverFactor(ctx, ids.grass);
          if (gc > matUB) matUB = gc;
        }
      }
      const upperAfterDhds =
        baseProbAfterH * Math.min(1, baseCovAfterH * matUB * covSlopeUB) * spSlopeUB;
      if (uAccept >= upperAfterDhds) return -1;
    }
  }

  const uP = u + 1;
  const uM = u - 1;
  let bPU: number;
  let bMU: number;
  if (wasm) {
    evalDyPairBase(
      ctx,
      wasm,
      bounds,
      useSingle,
      useActive,
      nTs0,
      nS,
      uP,
      uM,
      sNorm,
      centerXB,
      centerXL,
      spAmp,
      spRidgeW,
      centerHasTerrace,
      spTerraceStep,
      doRidgedWasm,
    );
    bPU = pairBaseOut.p;
    bMU = pairBaseOut.m;
  } else if (useSingle) {
    bPU = evalBaseHeightSingleProvAtU(ctx, centerXB, centerXL, uP, spAmp, spRidgeW, spTerraceStep);
    bMU = evalBaseHeightSingleProvAtU(ctx, centerXB, centerXL, uM, spAmp, spRidgeW, spTerraceStep);
  } else {
    bPU = evalBaseHeightNormalised(ctx, nTs0, nS, uP, TERRAIN_OCTAVES);
    bMU = evalBaseHeightNormalised(ctx, nTs0, nS, uM, TERRAIN_OCTAVES);
  }

  const hPlusU = stencilNoGully
    ? bPU
    : useFastCarve
      ? evalCarveFast(carveFast, sAbs, uP, bPU)
      : carveSet
        ? carveInSet(carveSet, sAbs, uP, bPU, true, null)
        : carvePoint(ctx, nTs0, nS, uP, bPU, true, null);
  const hMinusU = stencilNoGully
    ? bMU
    : useFastCarve
      ? evalCarveFast(carveFast, sAbs, uM, bMU)
      : carveSet
        ? carveInSet(carveSet, sAbs, uM, bMU, true, null)
        : carvePoint(ctx, nTs0, nS, uM, bMU, true, null);
  if (pass2) {
    return pass2.evalFinalAccept(hPlusU, hMinusU, h, uAbs, uAccept, surfaceM);
  }
  const dhdu = (hPlusU - hMinusU) * 0.5;
  const slope = Math.sqrt(dhds * dhds + dhdu * dhdu);
  if (slope > sp.slopeMaxRise) return -1;

  const matId = classifyMaterial(ctx, h, slope, uAbs, surfaceM);
  if (matId === ids.water || matId === ids.foundation || sp.allowedMat[matId] === 0) return -1;

  const matFactor = materialCoverFactor(ctx, matId);
  const coverSlopeFactor = slope <= 0.45 ? 1 : 1 - smoothstep(0.45, 1.15, slope);
  const cover = clamp(baseCovAfterH * matFactor * coverSlopeFactor, 0, 1);
  if (cover <= 0) return -1;
  const slope085 = sp.slopeMaxRise * 0.85;
  const spSlopeFade = slope <= slope085 ? 1 : 1 - smoothstep(slope085, sp.slopeMaxRise, slope);
  if (uAccept >= baseProbAfterH * cover * spSlopeFade) return -1;
  return applySlopeRidgeEmbed(h, hPlusS + hMinusS, hPlusU + hMinusU, slope, ctx.waterLevelM);
}

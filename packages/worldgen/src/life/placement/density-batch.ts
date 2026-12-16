// Batch habitat evaluation and custom-generator Pass-2 eval (#6903).
import { TILE_BASE_M } from '@arcward/core';
import { clamp, smoothstep } from '@arcward/detmath';
import type { RingContext } from '../../context/ring-context.ts';
import type { WorldGenerator } from '../../generators/types.ts';
import { classifyMaterial } from '../../terrain/layers.ts';
import {
  getLifePass2Kernel,
  type LifePass2Kernel,
  MAX_LIFE_HABITAT_BATCH,
} from '../wasm/runtime.ts';
import {
  type CompiledPlantSpecies,
  getPlantContext,
  materialCoverFactor,
  materialCoverFactorFor,
} from './density-context.ts';
import type { GeneratorCanopyProfile } from './profiles.ts';
import { applySlopeRidgeEmbed } from './slope-embed.ts';

/**
 * Batch evaluate expected tree density (`trees/m^2`) for `speciesIndex` over `count` terrain
 * samples `(h, slope, uAbs, provWeight, provCover, coverNoiseFactor, clumpFactor, surfaceM)`
 * packed at stride `8` in `inputs`. Uses `life-pass2-kernel` WASM when available (`0`-ULP parity
 * with `speciesDensity`), falling back cleanly to pure TypeScript.
 */
export function evalSpeciesHabitatBatch(
  ctx: RingContext,
  speciesIndex: number,
  inputs: Float64Array,
  count: number,
  out: Float64Array,
): void {
  const pctx = getPlantContext(ctx);
  if (!Number.isInteger(speciesIndex) || speciesIndex < 0 || speciesIndex >= pctx.species.length) {
    throw new RangeError(
      `evalSpeciesHabitatBatch: speciesIndex ${speciesIndex} out of range [0, ${pctx.species.length})`,
    );
  }
  const n = Math.max(0, Math.min(count | 0, Math.floor(inputs.length / 8), out.length));
  if (n === 0) return;
  const sp = pctx.species[speciesIndex] as CompiledPlantSpecies;
  if (!sp.isTree) {
    out.fill(0, 0, n);
    return;
  }

  const pass2 = getLifePass2Kernel();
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
    let offset = 0;
    while (offset < n) {
      const chunk = Math.min(MAX_LIFE_HABITAT_BATCH, n - offset);
      pass2.batchInF64.set(inputs.subarray(offset * 8, (offset + chunk) * 8));
      pass2.evalSpeciesHabitatBatch(chunk, sp.densityPerM2);
      out.set(pass2.batchOutF64.subarray(0, chunk), offset);
      offset += chunk;
    }
    return;
  }

  const ids = ctx.materialIds;
  const slope085 = sp.slopeMaxRise * 0.85;
  for (let i = 0; i < n; i++) {
    const base = i * 8;
    const h = inputs[base] as number;
    const slope = inputs[base + 1] as number;
    if (h <= ctx.waterLevelM || h < sp.altMinM || h > sp.altMaxM || slope > sp.slopeMaxRise) {
      out[i] = 0;
      continue;
    }
    const provWeight = inputs[base + 3] as number;
    const provCover = inputs[base + 4] as number;
    if (provWeight <= 0 || provCover <= 0) {
      out[i] = 0;
      continue;
    }
    const uAbs = inputs[base + 2] as number;
    const surfaceM = inputs[base + 7] as number;
    const matId = classifyMaterial(ctx, h, slope, uAbs, surfaceM);
    if (matId === ids.water || matId === ids.foundation || sp.allowedMat[matId] === 0) {
      out[i] = 0;
      continue;
    }
    const matFactor = materialCoverFactor(ctx, matId);
    const coverSlopeFactor = 1 - smoothstep(0.45, 1.15, slope);
    const coverAltFactor = 1 - smoothstep(1400, 2100, h);
    const shoreFactor = 0.55 + 0.45 * smoothstep(0, 6, h);
    const coverNoiseFactor = inputs[base + 5] as number;
    const cover = clamp(
      provCover * matFactor * coverSlopeFactor * coverAltFactor * shoreFactor * coverNoiseFactor,
      0,
      1,
    );
    if (cover <= 0) {
      out[i] = 0;
      continue;
    }
    const spSlopeFade = 1 - smoothstep(slope085, sp.slopeMaxRise, slope);
    let spAltFade = 1;
    if (sp.altEdgeM > 0) {
      spAltFade =
        smoothstep(sp.altMinM, sp.altMinM + sp.altEdgeM, h) *
        (1 - smoothstep(sp.altMaxM - sp.altEdgeM, sp.altMaxM, h));
    }
    const wetness = (1 - smoothstep(0, 60, h)) * 0.9 - smoothstep(350, 1400, h) * 0.85;
    const affDiff = wetness - sp.data.waterAffinity;
    const affMatch = clamp(1 - (affDiff < 0 ? -affDiff : affDiff) * 0.5, 0, 1);
    const affinityFactor = 0.65 + 0.55 * affMatch;
    const altAff = spAltFade * affinityFactor;
    const clumpFactor = inputs[base + 6] as number;
    out[i] = sp.densityPerM2 * provWeight * cover * spSlopeFade * altAff * clumpFactor;
  }
}

/** Populate `LifePass2Kernel` ring-invariant material cover & water constants cleanly. */
export function ensureLifePass2RingParams(ctx: RingContext, pass2Kernel: LifePass2Kernel): void {
  const ids = ctx.materialIds;
  pass2Kernel.ensureRingParams(
    ctx.ringKey,
    ctx.builderSeaOffset,
    ctx.waterLevelM,
    ctx.foundationBandM,
    materialCoverFactor(ctx, ids.snow),
    materialCoverFactor(ctx, ids.rock),
    materialCoverFactor(ctx, ids.sand),
    materialCoverFactor(ctx, ids.grass),
  );
}

/**
 * Pass 2 terrain evaluation: evaluates center ground/water first, then `dhds` before `dhdu`,
 * rejecting early on height, submerged river/lake surface, altitude, best material, and `dhds`
 * slope bounds before computing `dhdu`. Uses a hoisted tile `CarveSet`, active-site Voronoi
 * province bounds, and the WASM shared-cell stencil noise kernel when available while remaining
 * bit-identical to `groundAndWaterAt` / `heightAt`.
 * Returns terrain `h` on acceptance, or `-1` on rejection.
 */
export function evalCustomGeneratorTerrainProb(
  ctx: RingContext,
  customGen: WorldGenerator,
  profile: GeneratorCanopyProfile | null,
  sp: CompiledPlantSpecies,
  nTs0: number,
  nS: number,
  u: number,
  uAccept: number,
  preWeight: number,
  preCover: number,
): number {
  const h = customGen.heightAt(ctx, nTs0, nS, u);
  if (!Number.isFinite(h) || h <= ctx.waterLevelM || h < sp.altMinM || h > sp.altMaxM) return -1;

  const ids = ctx.materialIds;
  const matId = customGen.materialAt(ctx, nTs0, nS, u, h);
  if (matId === ids.water || matId === ids.foundation || sp.allowedMat[matId] === 0) return -1;

  const matFactor = materialCoverFactorFor(ctx, matId, profile);
  if (matFactor <= 0) return -1;

  const altStartM = profile ? profile.altFadeStartM : 1400;
  const altEndM = profile ? profile.altFadeEndM : 2100;
  const coverAltFactor = h <= altStartM ? 1 : 1 - smoothstep(altStartM, altEndM, h);
  if (coverAltFactor <= 0) return -1;

  const shoreMin = profile ? profile.shoreMinFactor : 0.55;
  const shoreBlend = profile ? profile.shoreBlendM : 6;
  const shoreFactor =
    h >= shoreBlend ? 1 : shoreMin + (1 - shoreMin) * smoothstep(0, shoreBlend, h);

  let spAltFade = 1;
  if (sp.altEdgeM > 0) {
    const lowEnd = sp.altMinM + sp.altEdgeM;
    const highStart = sp.altMaxM - sp.altEdgeM;
    if (h < lowEnd || h > highStart) {
      spAltFade =
        (h < lowEnd ? smoothstep(sp.altMinM, lowEnd, h) : 1) *
        (h > highStart ? 1 - smoothstep(highStart, sp.altMaxM, h) : 1);
    }
  }
  const baseWetness =
    (h < 60 ? (1 - smoothstep(0, 60, h)) * 0.9 : 0) -
    (h > 350 ? smoothstep(350, 1400, h) * 0.85 : 0);
  const wetness = profile ? clamp(baseWetness + profile.moistureBias, -1, 1) : baseWetness;
  const affDiff = wetness - sp.data.waterAffinity;
  const affMatch = clamp(1 - (affDiff < 0 ? -affDiff : affDiff) * 0.5, 0, 1);
  const affinityFactor = 0.65 + 0.55 * affMatch;

  const baseCovAfterH = preCover * coverAltFactor * shoreFactor;
  const baseProbAfterH = preWeight * spAltFade * affinityFactor;
  if (uAccept >= baseProbAfterH * Math.min(1, baseCovAfterH * matFactor)) return -1;

  let tsP = nTs0;
  let sP = nS + 1;
  let tsM = nTs0;
  let sM = nS - 1;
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

  const hPlusS = customGen.heightAt(ctx, tsP, sP, u);
  const hMinusS = customGen.heightAt(ctx, tsM, sM, u);
  const dhds = (hPlusS - hMinusS) * 0.5;
  const absDhds = dhds < 0 ? -dhds : dhds;
  if (absDhds > sp.slopeMaxRise) return -1;

  const hPlusU = customGen.heightAt(ctx, nTs0, nS, u + 1);
  const hMinusU = customGen.heightAt(ctx, nTs0, nS, u - 1);
  const dhdu = (hPlusU - hMinusU) * 0.5;
  const slope = Math.sqrt(dhds * dhds + dhdu * dhdu);
  if (slope > sp.slopeMaxRise) return -1;

  const slopeStart = profile ? profile.slopeFadeStart : 0.45;
  const slopeEnd = profile ? profile.slopeFadeEnd : 1.15;
  const coverSlopeFactor = slope <= slopeStart ? 1 : 1 - smoothstep(slopeStart, slopeEnd, slope);
  const cover = clamp(baseCovAfterH * matFactor * coverSlopeFactor, 0, 1);
  if (cover <= 0) return -1;
  const slope085 = sp.slopeMaxRise * 0.85;
  const spSlopeFade = slope <= slope085 ? 1 : 1 - smoothstep(slope085, sp.slopeMaxRise, slope);
  if (uAccept >= baseProbAfterH * cover * spSlopeFade) return -1;
  return applySlopeRidgeEmbed(h, hPlusS + hMinusS, hPlusU + hMinusU, slope, ctx.waterLevelM);
}

// How well a lineage suits a place (design 56). The lowest factor decides, and is named, so
// the survey tool can say why a grove is held back.
import { floorMod, TILE_BASE_M } from '@arcward/core';
import { clamp } from '@arcward/detmath';
import { type ClimateSample, climateInto, createClimateSample } from '../climate/climate.ts';
import type { RingContext } from '../context/ring-context.ts';
import { type CompiledPlantSpecies, getPlantContext } from '../life/placement/density.ts';
import { isOptionBPhaseInWindow } from '../life/placement/profiles.ts';
import { groundAndWaterAt, heightAt, materialAt } from '../terrain/layers.ts';
import { emptyWaterInfo } from '../water/carve/valley.ts';
import type { GroveFit, GroveLimitingFactor, GroveLineage, GrovePos } from './types.ts';

const water = emptyWaterInfo();
const climate: ClimateSample = createClimateSample();

/** Slope fit starts to fall at this share of the species' steepest slope. */
const SLOPE_COMFORT_SHARE = 0.7;

function dead(limitingFactor: GroveLimitingFactor): GroveFit {
  return { score: 0, limitingFactor };
}

/** 1 inside [lo, hi], falling in a straight line to 0 at `margin` outside it. */
function bandScore(v: number, lo: number, hi: number, margin: number): number {
  if (v < lo) return margin > 0 ? clamp(1 - (lo - v) / margin, 0, 1) : 0;
  if (v > hi) return margin > 0 ? clamp(1 - (v - hi) / margin, 0, 1) : 0;
  return 1;
}

/**
 * How well `lineage` suits `pos`: a score in [0, 1] and the factor that holds it back.
 * Pure: the same ring, lineage and place always give the same answer. Costs about ten
 * height samples, so call it once per planting (or use `grovePlants`, which remembers).
 */
export function groveFit(ctx: RingContext, lineage: GroveLineage, pos: GrovePos): GroveFit {
  const pctx = getPlantContext(ctx);
  const sp = pctx.species[lineage.speciesIndex] as CompiledPlantSpecies | undefined;
  if (
    !sp ||
    !pos ||
    !Number.isFinite(pos.ts0) ||
    !Number.isFinite(pos.s) ||
    !Number.isFinite(pos.u) ||
    !(ctx.tilesAround0 > 0) ||
    !(ctx.invHalfWidthM > 0)
  ) {
    return dead('off-world');
  }
  const uNorm = pos.u * ctx.invHalfWidthM;
  if (uNorm < -1 || uNorm > 1) return dead('off-world');
  const sNorm = floorMod((pos.ts0 + pos.s / TILE_BASE_M) * ctx.invTilesAround0, 1);
  if (pctx.optionBBandPairs > 0 && isOptionBPhaseInWindow(sNorm, pctx.optionBBandPairs)) {
    return dead('wrong-ground');
  }

  const h = groundAndWaterAt(ctx, pos.ts0, pos.s, pos.u, water);
  if (!Number.isFinite(h)) return dead('off-world');
  if (h <= ctx.waterLevelM || h < water.surfaceM) return dead('under-water');
  const mat = materialAt(ctx, pos.ts0, pos.s, pos.u);
  if (mat === ctx.materialIds.water) return dead('under-water');
  if (sp.allowedMat[mat] === 0) return dead('wrong-ground');

  let score = 1;
  let limitingFactor: GroveLimitingFactor = 'none';
  const take = (s: number, factor: GroveLimitingFactor): void => {
    if (s < score) {
      score = s;
      limitingFactor = factor;
    }
  };

  // Slope, as rise over run across 2 m, against the species' steepest slope.
  const dhds =
    (heightAt(ctx, pos.ts0, pos.s + 1, pos.u) - heightAt(ctx, pos.ts0, pos.s - 1, pos.u)) * 0.5;
  const dhdu =
    (heightAt(ctx, pos.ts0, pos.s, pos.u + 1) - heightAt(ctx, pos.ts0, pos.s, pos.u - 1)) * 0.5;
  const rise = Math.sqrt(dhds * dhds + dhdu * dhdu);
  if (Number.isFinite(rise)) {
    const comfort = sp.slopeMaxRise * SLOPE_COMFORT_SHARE;
    take(bandScore(rise, 0, comfort, sp.slopeMaxRise - comfort), 'too-steep');
  }

  // Altitude band, fading over the same edge the wild placement uses.
  if (h < sp.altMinM + sp.altEdgeM) {
    take(sp.altEdgeM > 0 ? clamp((h - sp.altMinM) / sp.altEdgeM, 0, 1) : 0, 'too-low');
  } else if (h > sp.altMaxM - sp.altEdgeM) {
    take(sp.altEdgeM > 0 ? clamp((sp.altMaxM - h) / sp.altEdgeM, 0, 1) : 0, 'too-high');
  }

  climateInto(ctx, sNorm, uNorm, climate, h);
  const [tLo, tHi] = lineage.comfortTempC;
  take(
    bandScore(climate.tempC, tLo, tHi, lineage.tempMarginC),
    climate.tempC < tLo ? 'too-cold' : 'too-hot',
  );
  const [wLo, wHi] = lineage.comfortWetness;
  take(
    bandScore(climate.wetness, wLo, wHi, lineage.wetnessMargin),
    climate.wetness < wLo ? 'too-dry' : 'too-wet',
  );

  return { score, limitingFactor };
}

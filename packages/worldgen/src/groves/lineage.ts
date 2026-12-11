// What a plant species tolerates on this ring, measured from where it grows wild (design 56:
// "plant them in the wrong climate and they fail, which teaches you the ring").
import { clamp } from '@arcward/detmath';
import { type ClimateSample, climateInto, createClimateSample } from '../climate/climate.ts';
import {
  createProvinceBlend,
  type RingContext,
  sampleProvinceInto,
} from '../context/ring-context.ts';
import { type CompiledPlantSpecies, getPlantContext } from '../life/placement/density.ts';
import { sampleCoarse } from '../terrain/layers.ts';
import type { GroveLineage } from './types.ts';

/** The wild range is read on this lattice (around the ring x across it), once per ring. */
const RANGE_SAMPLES_S = 96;
const RANGE_SAMPLES_U = 12;
/** Fewer wild samples than this and the species counts as a stranger to the ring. */
const MIN_RANGE_SAMPLES = 4;
/** Comfort is the wild mean plus or minus this many standard deviations ... */
const COMFORT_SIGMAS = 1.5;
/** ... but never narrower than this either side of the mean. */
const MIN_HALF_TEMP_C = 4;
const MIN_HALF_WETNESS = 0.08;
export const GROVE_TEMP_MARGIN_C = 8;
export const GROVE_WETNESS_MARGIN = 0.15;

const cache = new WeakMap<RingContext, readonly GroveLineage[]>();

function strangerLineage(sp: CompiledPlantSpecies): GroveLineage {
  // No wild range here: fall back on the species' own water affinity and a temperate band.
  const wet = clamp(0.45 + 0.25 * sp.data.waterAffinity, 0.1, 0.85);
  return {
    speciesIndex: sp.index,
    speciesId: sp.data.id,
    isTree: sp.isTree,
    comfortTempC: [6, 22],
    tempMarginC: GROVE_TEMP_MARGIN_C,
    comfortWetness: [wet - 0.12, wet + 0.12],
    wetnessMargin: GROVE_WETNESS_MARGIN,
    fromWildRange: false,
  };
}

function buildLineages(ctx: RingContext): readonly GroveLineage[] {
  const pctx = getPlantContext(ctx);
  const n = pctx.species.length;
  const count = new Float64Array(n);
  const sumT = new Float64Array(n);
  const sumT2 = new Float64Array(n);
  const sumW = new Float64Array(n);
  const sumW2 = new Float64Array(n);
  const blend = createProvinceBlend();
  const climate: ClimateSample = createClimateSample();

  for (let j = 0; j < RANGE_SAMPLES_U; j++) {
    const uNorm = ((j + 0.5) / RANGE_SAMPLES_U) * 1.8 - 0.9;
    for (let i = 0; i < RANGE_SAMPLES_S; i++) {
      const sNorm = (i + 0.5) / RANGE_SAMPLES_S;
      const coarse = sampleCoarse(ctx, sNorm, uNorm);
      if (coarse.water || !Number.isFinite(coarse.heightM)) continue;
      sampleProvinceInto(ctx, sNorm, uNorm, blend);
      climateInto(ctx, sNorm, uNorm, climate, coarse.heightM);
      if (!Number.isFinite(climate.tempC) || !Number.isFinite(climate.wetness)) continue;
      for (let k = 0; k < n; k++) {
        const sp = pctx.species[k] as CompiledPlantSpecies;
        if (sp.allowedProv[blend.dominantIndex] === 0) continue;
        if (coarse.heightM < sp.altMinM || coarse.heightM > sp.altMaxM) continue;
        count[k] = (count[k] as number) + 1;
        sumT[k] = (sumT[k] as number) + climate.tempC;
        sumT2[k] = (sumT2[k] as number) + climate.tempC * climate.tempC;
        sumW[k] = (sumW[k] as number) + climate.wetness;
        sumW2[k] = (sumW2[k] as number) + climate.wetness * climate.wetness;
      }
    }
  }

  const out: GroveLineage[] = [];
  for (let k = 0; k < n; k++) {
    const sp = pctx.species[k] as CompiledPlantSpecies;
    const c = count[k] as number;
    if (c < MIN_RANGE_SAMPLES) {
      out.push(strangerLineage(sp));
      continue;
    }
    const meanT = (sumT[k] as number) / c;
    const meanW = (sumW[k] as number) / c;
    const sdT = Math.sqrt(Math.max(0, (sumT2[k] as number) / c - meanT * meanT));
    const sdW = Math.sqrt(Math.max(0, (sumW2[k] as number) / c - meanW * meanW));
    const halfT = Math.max(MIN_HALF_TEMP_C, COMFORT_SIGMAS * sdT);
    const halfW = Math.max(MIN_HALF_WETNESS, COMFORT_SIGMAS * sdW);
    out.push({
      speciesIndex: sp.index,
      speciesId: sp.data.id,
      isTree: sp.isTree,
      comfortTempC: [meanT - halfT, meanT + halfT],
      tempMarginC: GROVE_TEMP_MARGIN_C,
      comfortWetness: [meanW - halfW, meanW + halfW],
      wetnessMargin: GROVE_WETNESS_MARGIN,
      fromWildRange: true,
    });
  }
  return out;
}

/** Every plant species as a grove lineage on this ring, indexed like `plantSpecies()`. */
export function groveLineages(ctx: RingContext): readonly GroveLineage[] {
  let all = cache.get(ctx);
  if (!all) {
    all = buildLineages(ctx);
    cache.set(ctx, all);
  }
  return all;
}

/**
 * The grove lineage of plant species `speciesIndex` (an index into `plantSpecies()`) on this
 * ring. The first call for a ring reads the species' wild ranges (a few milliseconds); later
 * calls are a lookup.
 */
export function groveLineage(ctx: RingContext, speciesIndex: number): GroveLineage {
  const all = groveLineages(ctx);
  if (!Number.isInteger(speciesIndex) || speciesIndex < 0 || speciesIndex >= all.length) {
    throw new RangeError(
      `groveLineage: speciesIndex ${speciesIndex} out of range [0, ${all.length})`,
    );
  }
  return all[speciesIndex] as GroveLineage;
}

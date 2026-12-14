// Which water is safe to drink (task worldgen-edible-life, design 75 section 4). Classifies the
// generated water at a place by kind and the local climate: seas are salt, running water is safe,
// still water trends to needing a filter as provinces get hotter, and hot dry basins turn foul
// or salty. Deterministic per ring seed and place.
import { floorMod, type RingSpec, TILE_BASE_M, type Water, type WaterKind } from '@arcward/core';
import { deriveSeed, hash2, seed32, toUnit } from '@arcward/rng';
import { climateInto, createClimateSample } from '../../climate/climate.ts';
import { type RingContext, ringContext } from '../../context/ring-context.ts';
import { createWater } from '../../water/water-at.ts';

export type WaterSafety = 'safe' | 'filter' | 'salt' | 'foul';

/** Still water is judged per 256 m patch, so one lake does not flicker between classes. */
const STILL_PATCH_M = 256;

interface RingWater {
  readonly ctx: RingContext;
  readonly water: Water;
  readonly seed: number;
}

const cache = new WeakMap<RingSpec, RingWater>();
const climate = createClimateSample();

function ringWater(spec: RingSpec): RingWater {
  let rw = cache.get(spec);
  if (!rw) {
    const ctx = ringContext(spec);
    rw = { ctx, water: createWater(ctx), seed: seed32(deriveSeed(spec.seed, 'water-safety')) };
    cache.set(spec, rw);
  }
  return rw;
}

/**
 * Pure classification. `patchUnit` is a per-place value in `[0, 1)`.
 * - `none`: nothing to drink here, so `foul`.
 * - `sea`: `salt`.
 * - `groundwater` (springs): `safe`.
 * - `river`, `stream`: `safe`, except in hot, dry country where low flow carries silt (`filter`).
 * - `lake` (still water): a dry closed basin is `salt`; otherwise the chance of needing a filter
 *   rises with temperature, from none at 12 °C to certain at 32 °C, and hot dry lakes can be `foul`.
 */
export function classifyWater(
  kind: WaterKind,
  tempC: number,
  wetness: number,
  patchUnit: number,
): WaterSafety {
  switch (kind) {
    case 'none':
      return 'foul';
    case 'sea':
      return 'salt';
    case 'groundwater':
      return 'safe';
    case 'river':
    case 'stream':
      return tempC > 30 && wetness < 0.2 ? 'filter' : 'safe';
    case 'lake': {
      if (wetness < 0.12) return 'salt';
      const hot = Math.min(1, Math.max(0, (tempC - 12) / 20));
      if (tempC > 28 && wetness < 0.3 && patchUnit < 0.35) return 'foul';
      return patchUnit < hot ? 'filter' : 'safe';
    }
    default:
      return 'foul';
  }
}

/**
 * Safety of the water at `(s, u)`, where `s` is metres along the ring from its origin (wrapped)
 * and `u` metres across it from the centre line. Where there is no water the answer is `foul`
 * (nothing safe to drink); ask `Water.waterAt` first when you need to know whether water is there.
 */
export function waterSafetyAt(spec: RingSpec, s: number, u: number): WaterSafety {
  if (!Number.isFinite(s) || !Number.isFinite(u)) return 'foul';
  const { ctx, water, seed } = ringWater(spec);
  const sAbs = floorMod(s, spec.circumferenceM);
  const ts0 = Math.floor(sAbs / TILE_BASE_M);
  const sample = water.waterAt(ts0, sAbs - ts0 * TILE_BASE_M, u);
  if (sample.kind === 'none') return 'foul';
  const sNorm = Math.min(0.999_999_999, sAbs / spec.circumferenceM);
  const uNorm = Math.max(-1, Math.min(1, u * ctx.invHalfWidthM));
  climateInto(ctx, sNorm, uNorm, climate);
  const patch = toUnit(
    hash2(seed, Math.floor(sAbs / STILL_PATCH_M), Math.floor(u / STILL_PATCH_M)),
  );
  return classifyWater(sample.kind, climate.tempC, climate.wetness, patch);
}

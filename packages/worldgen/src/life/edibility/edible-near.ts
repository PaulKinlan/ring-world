// Foods within reach of a place, for the survey (task worldgen-edible-life). Allocation-free once
// warm: the caller owns the `EdibleHit` objects and this fills them in.
//
// It reads the province assemblage (which species live there, and how abundant) at five probe
// points (the centre and four points on the radius), and the placement grid's plant cover
// (`plantCover`) at each probe, so plant foods vanish over bare rock and open water. Per-species
// density (`speciesDensity`) samples terrain and water once per species and probe, which a 100 m
// query cannot afford inside its 0.1 ms budget; a survey that needs the exact spot for one hit can
// ask `speciesDensity` for that species alone.
import { floorMod, type RingSpec, TILE_BASE_M } from '@arcward/core';
import {
  createProvinceBlend,
  type ProvinceBlend,
  type RingContext,
  ringContext,
  sampleProvinceInto,
} from '../../context/ring-context.ts';
import { PLANT_CELL_SIZE_M, plantCover } from '../placement/density.ts';
import { provinceAssemblage } from '../tree-of-life/assemblage.ts';
import { type EdiblePart, provinceSeedFor, ringEdibility } from './edibility.ts';

/** One food found near the query point. Fields are overwritten in place on every call. */
export interface EdibleHit {
  speciesId: string;
  lineageIndex: number;
  /** True for plant foods (fruit, leaf, root, resin); false for animal products. */
  plant: boolean;
  part: EdiblePart;
  food: number;
  risk: 0 | 1 | 2;
  needsCooking: boolean;
  /** Relative abundance in its province's assemblage, `(0, 1]`. */
  abundance: number;
  /** Plant cover `[0, 1]` at the probe where it was found (`1` for animal products). */
  cover: number;
  /** Where it was found: metres along the ring (wrapped) and across it. */
  s: number;
  u: number;
  /** Distance from the query point, metres. */
  distanceM: number;
}

/** Allocates `n` reusable hits for `edibleNear`. */
export function createEdibleHits(n: number): EdibleHit[] {
  return Array.from({ length: Math.max(0, Math.floor(n)) }, () => ({
    speciesId: '',
    lineageIndex: -1,
    plant: false,
    part: 'none' as EdiblePart,
    food: 0,
    risk: 0 as 0 | 1 | 2,
    needsCooking: false,
    abundance: 0,
    cover: 0,
    s: 0,
    u: 0,
    distanceM: 0,
  }));
}

interface Candidate {
  readonly speciesId: string;
  readonly lineageIndex: number;
  readonly plant: boolean;
  readonly part: EdiblePart;
  readonly food: number;
  readonly risk: 0 | 1 | 2;
  readonly needsCooking: boolean;
  readonly abundance: number;
}

interface NearCache {
  readonly ctx: RingContext;
  readonly byProvince: Map<string, readonly Candidate[]>;
}

const caches = new WeakMap<RingSpec, NearCache>();
const blend: ProvinceBlend = createProvinceBlend();
const PROBE_DS = [0, 1, -1, 0, 0];
const PROBE_DU = [0, 0, 0, 1, -1];
const MAX_PROVINCE_CACHE = 64;

function candidatesFor(spec: RingSpec, cache: NearCache, b: ProvinceBlend): readonly Candidate[] {
  const key = `${b.dominantIndex}:${b.cellS}:${b.cellU}`;
  const hit = cache.byProvince.get(key);
  if (hit) return hit;
  const edible = ringEdibility(spec);
  const style = cache.ctx.provinceStyles[b.dominantIndex]?.data;
  const out: Candidate[] = [];
  if (style) {
    const byId = new Map(edible.tree.species.map((sp) => [sp.id, sp]));
    const asm = provinceAssemblage(
      edible.tree,
      style,
      provinceSeedFor(spec.seed, b.cellS, b.cellU),
    );
    for (const m of asm.members) {
      const e = edible.bySpecies.get(m.speciesId);
      const sp = byId.get(m.speciesId);
      if (!e || !sp || e.part === 'none') continue;
      out.push({
        speciesId: m.speciesId,
        lineageIndex: m.lineageIndex,
        plant: e.part !== 'animal-product',
        part: e.part,
        food: e.food,
        risk: e.risk,
        needsCooking: e.needsCooking,
        abundance: m.abundance,
      });
    }
  }
  if (cache.byProvince.size >= MAX_PROVINCE_CACHE) {
    const oldest = cache.byProvince.keys().next().value;
    if (oldest !== undefined) cache.byProvince.delete(oldest);
  }
  cache.byProvince.set(key, out);
  return out;
}

function score(h: EdibleHit): number {
  return h.food * h.abundance * h.cover;
}

/**
 * Fills `out` with the foods found within `radiusM` of `(s, u)` (`s` metres along the ring from
 * its origin, wrapped; `u` metres across), one entry per species, safest and most plentiful first.
 * Returns the number filled, at most `out.length`. Allocates nothing once the provinces involved
 * have been seen (the first query in a province builds its candidate list).
 */
export function edibleNear(
  spec: RingSpec,
  s: number,
  u: number,
  radiusM: number,
  out: EdibleHit[],
): number {
  if (!Number.isFinite(s) || !Number.isFinite(u) || !(radiusM >= 0) || out.length === 0) return 0;
  let cache = caches.get(spec);
  if (!cache) {
    cache = { ctx: ringContext(spec), byProvince: new Map() };
    caches.set(spec, cache);
  }
  const ctx = cache.ctx;
  const C = spec.circumferenceM;
  const r = Math.max(PLANT_CELL_SIZE_M, radiusM);
  let n = 0;

  for (let p = 0; p < PROBE_DS.length; p++) {
    const ds = (PROBE_DS[p] as number) * r;
    const du = (PROBE_DU[p] as number) * r;
    if (p > 0 && radiusM < PLANT_CELL_SIZE_M) break;
    const ps = floorMod(s + ds, C);
    const pu = Math.max(-ctx.halfWidthM, Math.min(ctx.halfWidthM, u + du));
    sampleProvinceInto(ctx, Math.min(0.999_999_999, ps / C), pu * ctx.invHalfWidthM, blend);
    const cands = candidatesFor(spec, cache, blend);
    if (cands.length === 0) continue;
    const ts0 = Math.floor(ps / TILE_BASE_M);
    const cover = plantCover(ctx, ts0, ps - ts0 * TILE_BASE_M, pu);
    const dv = pu - u;
    const dist = Math.sqrt(ds * ds + dv * dv); // sqrt is IEEE-exact; hypot is not

    for (let c = 0; c < cands.length; c++) {
      const cand = cands[c] as Candidate;
      const cv = cand.plant ? cover : 1;
      if (cv <= 0) continue;
      let slot = -1;
      for (let i = 0; i < n; i++) {
        if ((out[i] as EdibleHit).speciesId === cand.speciesId) {
          slot = i;
          break;
        }
      }
      if (slot >= 0) {
        const prev = out[slot] as EdibleHit;
        // Keep the richer patch (or the nearer at equal richness).
        if (cand.abundance * cv < prev.abundance * prev.cover) continue;
        if (cand.abundance * cv === prev.abundance * prev.cover && dist >= prev.distanceM) continue;
      } else if (n < out.length) {
        slot = n++;
      } else {
        continue;
      }
      const h = out[slot] as EdibleHit;
      h.speciesId = cand.speciesId;
      h.lineageIndex = cand.lineageIndex;
      h.plant = cand.plant;
      h.part = cand.part;
      h.food = cand.food;
      h.risk = cand.risk;
      h.needsCooking = cand.needsCooking;
      h.abundance = cand.abundance;
      h.cover = cv;
      h.s = ps;
      h.u = pu;
      h.distanceM = dist;
    }
  }

  // Insertion sort in place: safest first, then most food on offer, then id for stability.
  for (let i = 1; i < n; i++) {
    const cur = out[i] as EdibleHit;
    let j = i - 1;
    while (j >= 0) {
      const prev = out[j] as EdibleHit;
      const before =
        prev.risk < cur.risk ||
        (prev.risk === cur.risk &&
          (score(prev) > score(cur) ||
            (score(prev) === score(cur) && prev.speciesId < cur.speciesId)));
      if (before) break;
      out[j + 1] = prev;
      j--;
    }
    out[j + 1] = cur;
  }
  return n;
}

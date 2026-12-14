// What each native species offers as food, derived from the ring's own tree of life (task
// worldgen-edible-life, design 75 section 4, decision 2026-12-08-life-native-to-the-ring).
// Traits (kingdom, habitat, ecological role, surface, size) and the species' own seed decide the
// answer; there are no lists of names. Learning what is safe is per ring because every ring has
// its own lineages.
import { provinceStyles as defaultProvinceStyles } from '@arcward/content';
import type { RingSpec, Seed } from '@arcward/core';
import { deriveSeed, Pcg32 } from '@arcward/rng';
import {
  createProvinceBlend,
  type RingContext,
  ringContext,
  sampleProvinceInto,
} from '../../context/ring-context.ts';
import {
  generateTreeOfLife,
  provinceAssemblage,
  type TreeOfLife,
} from '../tree-of-life/assemblage.ts';
import type { Species } from '../tree-of-life/species.ts';

/** The part of a species a survivor can eat, if any. */
export type EdiblePart = 'fruit' | 'leaf' | 'root' | 'resin' | 'animal-product' | 'none';

export interface Edibility {
  readonly part: EdiblePart;
  /** Food value of one serving in `[0, 1]` (one full meal is `1`). `0` when `part` is `none`. */
  readonly food: number;
  /** `0` safe, `1` upsets the stomach, `2` poisonous. */
  readonly risk: 0 | 1 | 2;
  /** True when raw eating raises the risk (cook at a fire first). */
  readonly needsCooking: boolean;
}

/** Every species' edibility for one ring, plus the arrival province it was checked against. */
export interface RingEdibility {
  readonly tree: TreeOfLife;
  readonly bySpecies: ReadonlyMap<string, Edibility>;
  readonly arrival: ArrivalProvince;
}

export interface ArrivalProvince {
  readonly styleId: string;
  readonly cellS: number;
  readonly cellU: number;
  /** Species ids in the arrival province's assemblage, most abundant first. */
  readonly speciesIds: readonly string[];
}

/** Safe foods guaranteed in the arrival province of every ring with life (task step 1). */
export const MIN_ARRIVAL_SAFE_FOODS = 3;

const NOT_FOOD: Edibility = Object.freeze({ part: 'none', food: 0, risk: 0, needsCooking: false });

const cache = new WeakMap<RingSpec, RingEdibility>();

/**
 * The province seed the biome scanner and field notes use for a jittered-grid province cell,
 * so all three name the same living things in the same place.
 */
export function provinceSeedFor(ringSeed: Seed, cellS: number, cellU: number): Seed {
  const sBits = BigInt.asUintN(32, BigInt(Math.trunc(cellS)));
  const uBits = BigInt.asUintN(32, BigInt(Math.trunc(cellU) + 1024));
  return BigInt.asUintN(64, ringSeed ^ (sBits * 0x9e37_79b9n) ^ (uBits * 0xbf58_476dn));
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

/** Derives one species' edibility from its traits and its own seed. Pure. */
export function deriveEdibility(sp: Species, strangeness: number): Edibility {
  const rng = new Pcg32(deriveSeed(sp.seed, 'edibility'));
  const roll = rng.nextFloat();
  const roll2 = rng.nextFloat();
  const sizeM = Math.max(0.05, ((sp.sizeRangeM[0] ?? 0) + (sp.sizeRangeM[1] ?? 0)) * 0.5);
  // Stranger rings grow stranger chemistry: more of their life is unsafe to eat.
  const danger = Math.min(0.85, 0.2 + strangeness * 0.45);

  // Drifters are too strange to trust, and pollinators are too small and too few to be worth
  // the hunt, whatever else they do (a drifting producer is still a drifter).
  if (sp.kingdom === 'drifters' || sp.role === 'pollinator') return NOT_FOOD;

  if (sp.kingdom === 'flora' || sp.role === 'producer') {
    let part: EdiblePart;
    if (sp.surface === 'glassy') part = roll < 0.5 ? 'resin' : 'none';
    else if (sp.habitat === 'wall') part = roll < 0.6 ? 'root' : 'leaf';
    else if (sp.habitat === 'sea') part = 'leaf';
    else if (sizeM >= 4) part = roll < 0.55 ? 'fruit' : 'resin';
    else part = roll < 0.4 ? 'fruit' : roll < 0.75 ? 'leaf' : 'root';
    if (part === 'none') return NOT_FOOD;
    const base = part === 'fruit' ? 0.35 : part === 'root' ? 0.4 : part === 'resin' ? 0.15 : 0.2;
    const risky = roll2 < danger * (sp.surface === 'chitin' ? 1.3 : 1);
    const risk: 0 | 1 | 2 = !risky ? 0 : roll2 < danger * 0.35 ? 2 : 1;
    return {
      part,
      food: round2(base + rng.nextFloat() * 0.2),
      risk,
      needsCooking: part === 'root' || (part === 'leaf' && risk === 1),
    };
  }

  // Animals: herbivores and filter feeders are the safe animal foods; predators, scavengers
  // and decomposers carry what they ate.
  const herbivore = sp.role === 'grazer' || sp.role === 'browser' || sp.role === 'filter-feeder';
  const risk: 0 | 1 | 2 = herbivore
    ? roll2 < danger * 0.5
      ? 1
      : 0
    : sp.role === 'predator'
      ? 1
      : 2;
  if (risk === 2 && roll < 0.5) return NOT_FOOD;
  return {
    part: 'animal-product',
    food: round2(Math.min(1, 0.45 + Math.min(sizeM, 3) * 0.1 + rng.nextFloat() * 0.15)),
    risk,
    needsCooking: true,
  };
}

function isSafeFood(e: Edibility | undefined): boolean {
  return e !== undefined && e.part !== 'none' && e.risk === 0;
}

function arrivalProvince(ctx: RingContext, tree: TreeOfLife): ArrivalProvince | null {
  // The page's default arrival is the ring origin (ts0 0, s 0, u 0).
  const blend = createProvinceBlend();
  sampleProvinceInto(ctx, 0, 0, blend);
  const style = ctx.provinceStyles[blend.dominantIndex]?.data ?? defaultProvinceStyles[0];
  if (!style) return null;
  const assemblage = provinceAssemblage(
    tree,
    style,
    provinceSeedFor(ctx.spec.seed, blend.cellS, blend.cellU),
  );
  const members = [...assemblage.members].sort(
    (a, b) => b.abundance - a.abundance || a.speciesId.localeCompare(b.speciesId),
  );
  return {
    styleId: style.id,
    cellS: blend.cellS,
    cellU: blend.cellU,
    speciesIds: members.map((m) => m.speciesId),
  };
}

/**
 * A lowered-risk copy of `e`, used when the arrival province would otherwise offer fewer than
 * `MIN_ARRIVAL_SAFE_FOODS` safe foods. The most abundant species of a starting province are the
 * base of its food web; a ring the player can arrive on must feed them.
 */
function softened(sp: Species, e: Edibility): Edibility {
  if (e.part !== 'none') return { ...e, risk: 0, needsCooking: e.needsCooking || e.risk > 0 };
  if (sp.kingdom === 'flora' || sp.role === 'producer') {
    return { part: 'leaf', food: 0.2, risk: 0, needsCooking: true };
  }
  return { part: 'animal-product', food: 0.5, risk: 0, needsCooking: true };
}

/** Builds (once per spec object) the edibility table for every species in the ring. */
export function ringEdibility(spec: RingSpec): RingEdibility {
  const hit = cache.get(spec);
  if (hit) return hit;
  const ctx = ringContext(spec);
  const tree = generateTreeOfLife(spec);
  const byId = new Map<string, Species>(tree.species.map((s) => [s.id, s]));
  const bySpecies = new Map<string, Edibility>();
  for (const sp of tree.species) {
    bySpecies.set(sp.id, deriveEdibility(sp, tree.biosphere.strangeness));
  }

  const arrival = arrivalProvince(ctx, tree) ?? {
    styleId: '',
    cellS: 0,
    cellU: 0,
    speciesIds: [],
  };
  let safe = arrival.speciesIds.filter((id) => isSafeFood(bySpecies.get(id))).length;
  for (const id of arrival.speciesIds) {
    if (safe >= MIN_ARRIVAL_SAFE_FOODS) break;
    const sp = byId.get(id);
    const e = bySpecies.get(id);
    if (!sp || !e || isSafeFood(e) || sp.kingdom === 'drifters') continue;
    bySpecies.set(id, softened(sp, e));
    safe++;
  }

  const result: RingEdibility = { tree, bySpecies, arrival };
  cache.set(spec, result);
  return result;
}

/** Edibility of one species of the ring's tree of life. Unknown ids are not food. */
export function edibilityOf(spec: RingSpec, speciesId: string): Edibility {
  return ringEdibility(spec).bySpecies.get(speciesId) ?? NOT_FOOD;
}

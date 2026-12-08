// Temporary structural mirror of `worldgen-tree-of-life` (#517, PR #499) types and
// `provinceAssemblage` fallback so `worldgen-ecology-grid` (#537) can stage cleanly in
// parallel inside `packages/worldgen/src/ecology/`. Swap to direct imports from
// `../life/tree-of-life/index.ts` once #517 merges to `main`.
import type { ProvinceStyleData } from '@arcward/content';
import type { Seed } from '@arcward/core';
import { clamp, dpow, lerp } from '@arcward/detmath';
import { deriveSeed, Pcg32 } from '@arcward/rng';

export type EcologicalRole =
  | 'producer'
  | 'grazer'
  | 'browser'
  | 'predator'
  | 'scavenger'
  | 'pollinator'
  | 'decomposer'
  | 'filter-feeder';

export type Habitat = 'sea' | 'land' | 'air' | 'wall';

export interface ClimateAffinity {
  readonly temperature: number;
  readonly moisture: number;
  readonly ruggedness: number;
}

/** Structural slice of `worldgen-tree-of-life`'s `Species` consumed by the ecology kernel. */
export interface EcologyTreeSpecies {
  readonly id: string;
  readonly lineageIndex: number;
  readonly styleId: string | null;
  readonly habitat: Habitat;
  readonly role: EcologicalRole;
  readonly climateAffinity: ClimateAffinity;
  readonly plant?: { readonly provinceStyles: readonly string[] };
}

/** Structural slice of `worldgen-tree-of-life`'s `TreeOfLife` consumed by the ecology kernel. */
export interface EcologyTreeOfLife {
  readonly biosphere: {
    readonly ringKey: string;
    readonly seed: Seed;
    readonly dominanceSkew: number;
  };
  readonly species: readonly EcologyTreeSpecies[];
}

export interface AssemblageMember {
  readonly speciesId: string;
  readonly lineageIndex: number;
  readonly role: EcologicalRole;
  readonly abundance: number;
}

export interface ProvinceAssemblage {
  readonly ringKey: string;
  readonly styleId: string;
  readonly seed: Seed;
  readonly members: readonly AssemblageMember[];
}

const MAX_ASSEMBLAGE_MEMBERS = 12;
const VALID_ID_RE = /^[a-z][a-z0-9-]*$/;

function sanitizeSlug(raw: string): string {
  const lowered = raw
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!lowered) return 'base';
  return VALID_ID_RE.test(lowered) ? lowered : `s-${lowered}`;
}

/**
 * Deterministic mirror of `provinceAssemblage` matching PR #499's exact signature and scoring
 * behaviour until `packages/worldgen/src/life/tree-of-life/` merges to `main`.
 */
export function provinceAssemblageCompat(
  tree: EcologyTreeOfLife,
  style: ProvinceStyleData,
  provinceSeed: Seed,
): ProvinceAssemblage {
  const seedLo = Number(BigInt.asUintN(32, provinceSeed));
  const seedHi = Number(BigInt.asUintN(32, provinceSeed >> 32n));
  const seed = deriveSeed(tree.biosphere.seed, 'assemblage', style.id, seedHi, seedLo);
  const targetRugged = clamp(
    style.ridgeWeight * 0.7 + clamp(style.heightAmplitudeM / 800, 0, 1) * 0.3,
    0,
    1,
  );
  const styleSlug = sanitizeSlug(style.id);
  const scored: { species: EcologyTreeSpecies; fit: number }[] = [];
  for (let i = 0; i < tree.species.length; i++) {
    const sp = tree.species[i] as EcologyTreeSpecies;
    if (
      sp.plant &&
      !sp.plant.provinceStyles.includes(style.id) &&
      !sp.plant.provinceStyles.includes(styleSlug)
    ) {
      continue;
    }
    const rng = new Pcg32(deriveSeed(seed, sp.id));
    const ruggedFit = 1 - Math.abs(sp.climateAffinity.ruggedness - targetRugged);
    const styleMatch = sp.styleId === style.id ? 0.45 : sp.styleId === null ? 0.2 : 0.25;
    const roleBonus = sp.role === 'producer' ? 0.18 : 0.08;
    const fit = Math.max(0.01, ruggedFit * 0.55 + styleMatch + roleBonus + rng.range(0, 0.14));
    scored.push({ species: sp, fit });
  }

  const byFitDesc = (
    a: { species: EcologyTreeSpecies; fit: number },
    b: { species: EcologyTreeSpecies; fit: number },
  ) => b.fit - a.fit || (a.species.id < b.species.id ? -1 : a.species.id > b.species.id ? 1 : 0);
  scored.sort(byFitDesc);

  const limit = Math.min(MAX_ASSEMBLAGE_MEMBERS, scored.length);
  if (limit === 0) {
    return { ringKey: tree.biosphere.ringKey, styleId: style.id, seed, members: [] };
  }

  const chosen: { species: EcologyTreeSpecies; fit: number }[] = [];
  const pickedIdx = new Set<number>();
  const seenRoles = new Set<EcologicalRole>();
  for (let i = 0; i < scored.length && chosen.length < limit; i++) {
    const item = scored[i] as { species: EcologyTreeSpecies; fit: number };
    if (seenRoles.has(item.species.role)) continue;
    seenRoles.add(item.species.role);
    pickedIdx.add(i);
    chosen.push(item);
  }
  for (let i = 0; i < scored.length && chosen.length < limit; i++) {
    if (pickedIdx.has(i)) continue;
    chosen.push(scored[i] as { species: EcologyTreeSpecies; fit: number });
  }
  chosen.sort(byFitDesc);

  const skew = tree.biosphere.dominanceSkew;
  const fitExp = lerp(0.9, 6.0, skew);
  const rankExp = -lerp(0.22, 2.35, skew);
  const rawWeights: number[] = [];
  let total = 0;
  for (let r = 0; r < chosen.length; r++) {
    const item = chosen[r] as { species: EcologyTreeSpecies; fit: number };
    const w = dpow(item.fit, fitExp) * dpow(r + 1, rankExp);
    rawWeights.push(w);
    total += w;
  }

  const members: AssemblageMember[] = chosen.map((item, r) => ({
    speciesId: item.species.id,
    lineageIndex: item.species.lineageIndex,
    role: item.species.role,
    abundance: (rawWeights[r] as number) / total,
  }));

  return { ringKey: tree.biosphere.ringKey, styleId: style.id, seed, members };
}

// Complete tree-of-life assembly and deterministic per-province ecological assemblages (design 12).
import {
  provinceStyles as defaultProvinceStyles,
  type PlantSpecies,
  type ProvinceStyleData,
} from '@arcward/content';
import type { RingSpec, Seed } from '@arcward/core';
import { clamp, dpow, lerp } from '@arcward/detmath';
import { deriveSeed, Pcg32 } from '@arcward/rng';
import { type Biosphere, generateBiosphere, type TreeOfLifeOptions } from './biosphere.ts';
import { deriveLineage, type Lineage } from './lineages.ts';
import { deriveSpecies, type EcologicalRole, type Species } from './species.ts';

const MAX_ASSEMBLAGE_MEMBERS = 12;

/** Full deterministic phylogeny for one ring plus projected flora compatible with `growTree`. */
export interface TreeOfLife {
  readonly biosphere: Biosphere;
  readonly lineages: readonly Lineage[];
  readonly species: readonly Species[];
  readonly flora: readonly PlantSpecies[];
}

/** One species entry inside a province's starting ecological assemblage. */
export interface AssemblageMember {
  readonly speciesId: string;
  readonly lineageIndex: number;
  readonly role: EcologicalRole;
  /** Normalized relative abundance; all entries in a non-empty assemblage sum to `1`. */
  readonly abundance: number;
}

/** Starting ecological species mix for one province, ready for future ecology grid seeding. */
export interface ProvinceAssemblage {
  readonly ringKey: string;
  readonly styleId: string;
  readonly seed: Seed;
  readonly members: readonly AssemblageMember[];
}

/**
 * Generates the ring's complete native tree of life (`biosphere -> lineages -> species`) and
 * guarantees at least one valid `TreeSpecies` and one valid `GroundcoverSpecies` for every
 * supplied (or built-in) `ProvinceStyleData`.
 */
export function generateTreeOfLife(spec: RingSpec, opts: TreeOfLifeOptions = {}): TreeOfLife {
  const biosphere = generateBiosphere(spec, opts);
  const styles = opts.provinceStyles ?? defaultProvinceStyles;
  const lineages: Lineage[] = [];
  for (let i = 0; i < biosphere.lineageCount; i++) {
    lineages.push(deriveLineage(biosphere, i));
  }

  const landFlora = lineages.filter(
    (l) => l.kingdom === 'flora' && (l.habitat === 'land' || l.habitat === 'wall'),
  );
  const primaryFlora = landFlora[0] as Lineage;

  const species: Species[] = [];
  const flora: PlantSpecies[] = [];

  for (let i = 0; i < lineages.length; i++) {
    const lineage = lineages[i] as Lineage;
    for (let v = 0; v < 2; v++) {
      const sp = deriveSpecies(biosphere, lineage, v);
      species.push(sp);
      if (sp.plant) flora.push(sp.plant);
    }
  }

  // Emit one province-adapted tree + groundcover specialist per province style from the ring's
  // terrestrial flora clades, ensuring full coverage for custom `provinceStyles` lists as well.
  for (let s = 0; s < styles.length; s++) {
    const style = styles[s] as ProvinceStyleData;
    const clade = landFlora[s % landFlora.length] ?? primaryFlora;
    const treeSp = deriveSpecies(biosphere, clade, 0, style);
    const groundSp = deriveSpecies(biosphere, clade, 1, style);
    species.push(treeSp, groundSp);
    if (treeSp.plant) flora.push(treeSp.plant);
    if (groundSp.plant) flora.push(groundSp.plant);
  }

  return { biosphere, lineages, species, flora };
}

/**
 * Selects and weights species from `tree` for a province style and seed.
 * Weights are strictly positive, deterministic, normalized to sum to `1`, and concentrated
 * according to `tree.biosphere.dominanceSkew` (e.g. monocultures on `failing` rings).
 */
export function provinceAssemblage(
  tree: TreeOfLife,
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
  const scored: { species: Species; fit: number }[] = [];
  for (let i = 0; i < tree.species.length; i++) {
    const sp = tree.species[i] as Species;
    const rng = new Pcg32(deriveSeed(seed, sp.id));
    const ruggedFit = 1 - Math.abs(sp.climateAffinity.ruggedness - targetRugged);
    const styleMatch =
      sp.styleId === style.id
        ? 0.45
        : sp.styleId === null
          ? 0.2
          : sp.plant?.provinceStyles.includes(style.id)
            ? 0.25
            : 0.02;
    const roleBonus = sp.role === 'producer' ? 0.18 : 0.08;
    const fit = Math.max(0.01, ruggedFit * 0.55 + styleMatch + roleBonus + rng.range(0, 0.14));
    scored.push({ species: sp, fit });
  }

  scored.sort(
    (a, b) =>
      b.fit - a.fit || (a.species.id < b.species.id ? -1 : a.species.id > b.species.id ? 1 : 0),
  );

  const limit = Math.min(MAX_ASSEMBLAGE_MEMBERS, scored.length);
  const chosen = scored.slice(0, limit);
  if (chosen.length === 0) {
    return { ringKey: tree.biosphere.ringKey, styleId: style.id, seed, members: [] };
  }

  // Ensure at least one producer leads into the food web if the tree has any producer at all.
  if (!chosen.some((c) => c.species.role === 'producer')) {
    const firstProducer = scored.find((c) => c.species.role === 'producer');
    if (firstProducer) chosen[chosen.length - 1] = firstProducer;
  }

  const skew = tree.biosphere.dominanceSkew;
  const fitExp = lerp(0.9, 6.0, skew);
  const rankExp = -lerp(0.22, 2.35, skew);
  const rawWeights: number[] = [];
  let total = 0;
  for (let r = 0; r < chosen.length; r++) {
    const item = chosen[r] as { species: Species; fit: number };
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

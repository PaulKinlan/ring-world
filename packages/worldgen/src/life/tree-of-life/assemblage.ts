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
import { deriveAllLineages, type Lineage } from './lineages.ts';
import { deriveTreeSpeciesBatch, type EcologicalRole, type Species } from './species.ts';
import {
  computeAssemblageAbundances,
  getTreeOfLifeRuntime,
  slugCached,
  tryScoreAssemblageWasm,
} from './wasm/runtime.ts';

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
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const biosphere = generateBiosphere(spec, safeOpts);
  const styles = Array.isArray(safeOpts.provinceStyles)
    ? safeOpts.provinceStyles
    : defaultProvinceStyles;
  const { lineages, inWasmMem } = deriveAllLineages(biosphere);

  const landFlora = lineages.filter(
    (l) => l.kingdom === 'flora' && (l.habitat === 'land' || l.habitat === 'wall'),
  );
  const { species, flora } = deriveTreeSpeciesBatch(
    biosphere,
    lineages,
    landFlora,
    styles,
    inWasmMem,
  );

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
  if (
    !tree ||
    typeof tree !== 'object' ||
    !tree.biosphere ||
    typeof tree.biosphere.seed !== 'bigint' ||
    !Array.isArray(tree.species)
  ) {
    throw new RangeError('provinceAssemblage: tree must be a valid TreeOfLife');
  }
  if (!style || typeof style !== 'object' || typeof style.id !== 'string') {
    throw new RangeError('provinceAssemblage: style must be a ProvinceStyleData with a string id');
  }
  if (typeof provinceSeed !== 'bigint') {
    throw new RangeError(
      `provinceAssemblage: provinceSeed must be a bigint, got ${typeof provinceSeed}`,
    );
  }
  const seedLo = Number(BigInt.asUintN(32, provinceSeed));
  const seedHi = Number(BigInt.asUintN(32, provinceSeed >> 32n));
  const ridgeW = Number.isFinite(style.ridgeWeight) ? style.ridgeWeight : 0;
  const ampM = Number.isFinite(style.heightAmplitudeM) ? style.heightAmplitudeM : 0;
  const targetRugged = clamp(ridgeW * 0.7 + clamp(ampM / 800, 0, 1) * 0.3, 0, 1);
  const rt = getTreeOfLifeRuntime();
  const styleSlug = slugCached(rt, style.id);

  const eligible: Species[] = [];
  for (let i = 0; i < tree.species.length; i++) {
    const sp = tree.species[i];
    if (!sp) continue;
    if (
      sp.plant &&
      Array.isArray(sp.plant.provinceStyles) &&
      !sp.plant.provinceStyles.includes(style.id) &&
      !sp.plant.provinceStyles.includes(styleSlug)
    ) {
      continue;
    }
    eligible.push(sp);
  }

  let seed: Seed;
  const scored: { species: Species; fit: number }[] = new Array(eligible.length);
  const wasmScored = tryScoreAssemblageWasm(
    tree.biosphere.seed,
    style.id,
    seedHi,
    seedLo,
    eligible,
    targetRugged,
  );
  if (wasmScored) {
    seed = wasmScored.seed;
    const fits = wasmScored.fits;
    for (let i = 0; i < eligible.length; i++) {
      const rawFit = fits[i] as number;
      const fit = Number.isFinite(rawFit) && rawFit > 0 ? rawFit : 0.01;
      scored[i] = { species: eligible[i] as Species, fit };
    }
  } else {
    seed = deriveSeed(tree.biosphere.seed, 'assemblage', style.id, seedHi, seedLo);
    for (let i = 0; i < eligible.length; i++) {
      const sp = eligible[i] as Species;
      const rng = new Pcg32(deriveSeed(seed, sp.id));
      const spRugged = Number.isFinite(sp.climateAffinity?.ruggedness)
        ? sp.climateAffinity.ruggedness
        : 0.5;
      const ruggedFit = 1 - Math.abs(spRugged - targetRugged);
      const styleMatch = sp.styleId === style.id ? 0.45 : sp.styleId === null ? 0.2 : 0.25;
      const roleBonus = sp.role === 'producer' ? 0.18 : 0.08;
      const rawFit = ruggedFit * 0.55 + styleMatch + roleBonus + rng.range(0, 0.14);
      const fit = Number.isFinite(rawFit) ? Math.max(0.01, rawFit) : 0.01;
      scored[i] = { species: sp, fit };
    }
  }

  const byFitDesc = (a: { species: Species; fit: number }, b: { species: Species; fit: number }) =>
    b.fit - a.fit || (a.species.id < b.species.id ? -1 : a.species.id > b.species.id ? 1 : 0);
  scored.sort(byFitDesc);

  const limit = Math.min(MAX_ASSEMBLAGE_MEMBERS, scored.length);
  if (limit === 0) {
    return { ringKey: tree.biosphere.ringKey, styleId: style.id, seed, members: [] };
  }

  // Reserve one slot for the highest-fit eligible representative of each present ecological role
  // so producers never crowd out available consumer/decomposer/pollinator roles.
  const chosen: { species: Species; fit: number }[] = [];
  const pickedIdx = new Set<number>();
  const seenRoles = new Set<EcologicalRole>();
  for (let i = 0; i < scored.length && chosen.length < limit; i++) {
    const item = scored[i] as { species: Species; fit: number };
    if (seenRoles.has(item.species.role)) continue;
    seenRoles.add(item.species.role);
    pickedIdx.add(i);
    chosen.push(item);
  }
  for (let i = 0; i < scored.length && chosen.length < limit; i++) {
    if (pickedIdx.has(i)) continue;
    chosen.push(scored[i] as { species: Species; fit: number });
  }
  chosen.sort(byFitDesc);

  const skew = clamp(
    Number.isFinite(tree.biosphere.dominanceSkew) ? tree.biosphere.dominanceSkew : 0.34,
    0,
    1,
  );
  const fitExp = lerp(0.9, 6.0, skew);
  const rankExp = -lerp(0.22, 2.35, skew);
  const abundances =
    chosen.length <= 12
      ? computeAssemblageAbundances(
          chosen.map((c) => c.fit),
          fitExp,
          rankExp,
        )
      : [];
  const hasValidWasmAbundances =
    abundances.length === chosen.length && abundances.every((a) => Number.isFinite(a) && a > 0);
  let members: AssemblageMember[];
  if (hasValidWasmAbundances) {
    members = chosen.map((item, r) => ({
      speciesId: item.species.id,
      lineageIndex: item.species.lineageIndex,
      role: item.species.role,
      abundance: abundances[r] as number,
    }));
  } else {
    const rawWeights: number[] = [];
    let total = 0;
    for (let r = 0; r < chosen.length; r++) {
      const item = chosen[r] as { species: Species; fit: number };
      const w = dpow(item.fit, fitExp) * dpow(r + 1, rankExp);
      const safeW = Number.isFinite(w) && w > 0 ? w : 0;
      rawWeights.push(safeW);
      total += safeW;
    }

    const fallback = 1 / chosen.length;
    const hasValidTotal = Number.isFinite(total) && total > 0;
    members = chosen.map((item, r) => ({
      speciesId: item.species.id,
      lineageIndex: item.species.lineageIndex,
      role: item.species.role,
      abundance: hasValidTotal ? (rawWeights[r] as number) / total : fallback,
    }));
  }

  return { ringKey: tree.biosphere.ringKey, styleId: style.id, seed, members };
}

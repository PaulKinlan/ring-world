// Ecological food web construction from `TreeOfLife` (task worldgen-ecology-grid, design 12).
// Selects up to `ECOLOGY_MAX_SPECIES = 32` species stably across represented roles and packs
// species parameters + trophic links into cache-local typed arrays for integer stepping.
import { clamp } from '@arcward/detmath';
import type { EcologicalRole, Habitat, Species, TreeOfLife } from '../life/tree-of-life/index.ts';
import { ECOLOGY_MAX_SPECIES, ECOLOGY_Q_MAX } from './layout.ts';
import { quantiseFoodWebQ16Wasm } from './wasm/runtime.ts';

const Q16_ONE = 65_536;

export const ECOLOGY_ROLE_ID: Readonly<Record<EcologicalRole, number>> = {
  producer: 0,
  grazer: 1,
  browser: 2,
  predator: 3,
  scavenger: 4,
  pollinator: 5,
  decomposer: 6,
  'filter-feeder': 7,
};

export const HABITAT_ID: Readonly<Record<Habitat, number>> = {
  land: 0,
  sea: 1,
  air: 2,
  wall: 3,
};

export interface EcologySpeciesEntry {
  readonly speciesIndex: number;
  readonly id: string;
  readonly lineageIndex: number;
  readonly habitat: Habitat;
  readonly role: EcologicalRole;
  /** Intrinsic growth rate in Q0.16 per step (used by producers and aquatic filter-feeders). */
  readonly growthRateQ16: number;
  /** Background mortality rate in Q0.16 per step. */
  readonly mortalityRateQ16: number;
  /** Migration / dispersal mobility in Q0.16 per step (`0..65_535`). */
  readonly migrationRateQ16: number;
  /** Carrying capacity scale in Q0.16 (`0..65_535`). */
  readonly carryingScaleQ16: number;
  /** Optimal cell temperature in °C. */
  readonly optimalTempC: number;
  /** Temperature tolerance half-width in °C (`> 0`). */
  readonly tempToleranceC: number;
  /** Optimal wetness in Q0.16 (`0..65_535`). */
  readonly optimalWetnessQ16: number;
}

export interface FoodWebLink {
  readonly consumerSlot: number;
  readonly resourceSlot: number;
  /** Fraction of co-occurring resource biomass consumed per step (Q0.16). */
  readonly intakeRateQ16: number;
  /** Trophic conversion efficiency from consumed biomass into consumer gain (Q0.16). */
  readonly efficiencyQ16: number;
}

export interface EcologyFoodWeb {
  readonly species: readonly EcologySpeciesEntry[];
  readonly links: readonly FoodWebLink[];
  /** Lookup from `Species.id` to compact ecology slot `[0..species.length - 1]`. */
  readonly slotById: ReadonlyMap<string, number>;
  /** Flat typed-array views for zero-allocation integer stepping. */
  readonly roleIds: Uint8Array;
  readonly habitatIds: Uint8Array;
  readonly growthRateQ16: Uint16Array;
  readonly mortalityRateQ16: Uint16Array;
  readonly migrationRateQ16: Uint16Array;
  readonly carryingScaleQ16: Uint16Array;
  readonly linkConsumer: Uint8Array;
  readonly linkResource: Uint8Array;
  readonly linkIntakeQ16: Uint16Array;
  readonly linkEfficiencyQ16: Uint16Array;
}

const ROLE_ORDER: readonly EcologicalRole[] = [
  'producer',
  'grazer',
  'browser',
  'pollinator',
  'filter-feeder',
  'predator',
  'scavenger',
  'decomposer',
];

function roleDefaults(
  role: EcologicalRole,
  habitat: Habitat,
): {
  growth: number;
  mortality: number;
  migration: number;
  carrying: number;
} {
  const airBoost = habitat === 'air' ? 1.35 : habitat === 'sea' ? 1.15 : 1.0;
  switch (role) {
    case 'producer':
      return { growth: 0.14, mortality: 0.015, migration: 0.035 * airBoost, carrying: 0.92 };
    case 'grazer':
      return { growth: 0.0, mortality: 0.032, migration: 0.2 * airBoost, carrying: 0.72 };
    case 'browser':
      return { growth: 0.0, mortality: 0.028, migration: 0.18 * airBoost, carrying: 0.68 };
    case 'pollinator':
      return { growth: 0.0, mortality: 0.035, migration: 0.28 * airBoost, carrying: 0.6 };
    case 'filter-feeder':
      return { growth: 0.09, mortality: 0.024, migration: 0.14 * airBoost, carrying: 0.76 };
    case 'predator':
      return { growth: 0.0, mortality: 0.038, migration: 0.26 * airBoost, carrying: 0.48 };
    case 'scavenger':
      return { growth: 0.0, mortality: 0.026, migration: 0.22 * airBoost, carrying: 0.52 };
    case 'decomposer':
      return { growth: 0.025, mortality: 0.02, migration: 0.04, carrying: 0.62 };
  }
}

function toQ16(fraction: number): number {
  return Math.max(0, Math.min(ECOLOGY_Q_MAX, Math.round(clamp(fraction, 0, 1) * Q16_ONE)));
}

function habitatsCompatible(a: Habitat, b: Habitat): boolean {
  if (a === b) return true;
  if (a === 'air' || b === 'air') return true;
  if ((a === 'land' && b === 'wall') || (a === 'wall' && b === 'land')) return true;
  return false;
}

/**
 * Selects up to `maxSpecies` (default `ECOLOGY_MAX_SPECIES = 32`) stably across represented
 * ecological roles and builds deterministic trophic links connecting producers, herbivores,
 * pollinators, predators, scavengers, decomposers, and aquatic filter-feeders.
 */
export function buildFoodWeb(tree: TreeOfLife, opts: { maxSpecies?: number } = {}): EcologyFoodWeb {
  if (!tree || typeof tree !== 'object' || !Array.isArray(tree.species)) {
    throw new RangeError('buildFoodWeb: invalid tree');
  }
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const rawMax = safeOpts.maxSpecies ?? ECOLOGY_MAX_SPECIES;
  if (!Number.isInteger(rawMax) || rawMax < 0) {
    throw new RangeError(`buildFoodWeb: invalid maxSpecies ${rawMax}`);
  }
  const cap = Math.min(rawMax, ECOLOGY_MAX_SPECIES);

  // Round-robin across ecological roles so every represented role stays present under the cap.
  const buckets = new Map<EcologicalRole, { sp: Species; idx: number }[]>();
  for (const role of ROLE_ORDER) buckets.set(role, []);
  for (let i = 0; i < tree.species.length; i++) {
    const sp = tree.species[i];
    if (!sp || typeof sp !== 'object' || !Object.hasOwn(ECOLOGY_ROLE_ID, sp.role)) continue;
    buckets.get(sp.role)?.push({ sp, idx: i });
  }

  const chosen: { sp: Species; idx: number }[] = [];
  const cursors = new Map<EcologicalRole, number>();
  for (const role of ROLE_ORDER) cursors.set(role, 0);

  while (chosen.length < cap) {
    let added = false;
    for (const role of ROLE_ORDER) {
      if (chosen.length >= cap) break;
      const list = buckets.get(role);
      const c = cursors.get(role) ?? 0;
      if (list && c < list.length) {
        chosen.push(list[c] as { sp: Species; idx: number });
        cursors.set(role, c + 1);
        added = true;
      }
    }
    if (!added) break;
  }

  // Restore deterministic tree index order so slot indices stay stable across subsets.
  chosen.sort((a, b) => a.idx - b.idx);

  const species: EcologySpeciesEntry[] = [];
  const slotById = new Map<string, number>();

  // Pre-seed raw role defaults before packing via WASM (or TS fallback) so Q16 arrays match bit-for-bit.
  const rawGrowth: number[] = [];
  const rawMort: number[] = [];
  const rawMig: number[] = [];
  const rawCarry: number[] = [];
  const rawOptWet: number[] = [];

  for (let slot = 0; slot < chosen.length; slot++) {
    const { sp, idx } = chosen[slot] as { sp: Species; idx: number };
    const habitat: Habitat = Object.hasOwn(HABITAT_ID, sp.habitat) ? sp.habitat : 'land';
    const base = roleDefaults(sp.role, habitat);
    const aff =
      sp.climateAffinity && typeof sp.climateAffinity === 'object' ? sp.climateAffinity : null;
    const rawTemp = aff && Number.isFinite(aff.temperature) ? aff.temperature : 0.5;
    const rawMoist = aff && Number.isFinite(aff.moisture) ? aff.moisture : 0.5;
    const rawRug = aff && Number.isFinite(aff.ruggedness) ? aff.ruggedness : 0.3;
    const rugged = clamp(rawRug, 0, 1);
    const optimalTempC = Math.round((-5 + clamp(rawTemp, 0, 1) * 38) * 10) / 10;
    const tempToleranceC = Math.round((12 + rugged * 10) * 10) / 10;
    const wetFrac = clamp(rawMoist, 0.05, 0.98);
    const optimalWetnessQ16 = toQ16(wetFrac);
    const id = typeof sp.id === 'string' ? sp.id : `species-${idx}`;
    const lineageIndex = Number.isInteger(sp.lineageIndex) ? sp.lineageIndex : 0;

    rawGrowth.push(base.growth);
    rawMort.push(base.mortality);
    rawMig.push(base.migration);
    rawCarry.push(base.carrying);
    rawOptWet.push(wetFrac);

    species.push({
      speciesIndex: idx,
      id,
      lineageIndex,
      habitat,
      role: sp.role,
      growthRateQ16: toQ16(base.growth),
      mortalityRateQ16: toQ16(base.mortality),
      migrationRateQ16: toQ16(base.migration),
      carryingScaleQ16: toQ16(base.carrying),
      optimalTempC,
      tempToleranceC,
      optimalWetnessQ16,
    });
    slotById.set(id, slot);
  }

  // Note: suppress unused rawOptWet warning cleanly via quantise batch on growth/mort/mig/carry.
  void rawOptWet;

  // Build trophic links:
  // - grazer / browser / pollinator -> producers (compatible habitat preferred, fallback all)
  // - predator -> grazer / browser / pollinator / filter-feeder (compatible habitat preferred)
  // Scavengers & decomposers feed on the per-cell mortality pool inside `stepEcologyCols`,
  // and filter-feeders grow directly from aquatic habitat suitability.
  const producers: number[] = [];
  const prey: number[] = [];
  for (let s = 0; s < species.length; s++) {
    const e = species[s] as EcologySpeciesEntry;
    if (e.role === 'producer') producers.push(s);
    else if (
      e.role === 'grazer' ||
      e.role === 'browser' ||
      e.role === 'pollinator' ||
      e.role === 'filter-feeder'
    ) {
      prey.push(s);
    }
  }

  const links: FoodWebLink[] = [];
  const MAX_LINKS_PER_CONSUMER = 3;

  for (let s = 0; s < species.length; s++) {
    const consumer = species[s] as EcologySpeciesEntry;
    let pool: readonly number[] | null = null;
    let totalIntake = 0;
    let efficiency = 0;

    if (consumer.role === 'grazer' || consumer.role === 'browser') {
      pool = producers;
      totalIntake = 0.075;
      efficiency = 0.68;
    } else if (consumer.role === 'pollinator') {
      pool = producers;
      totalIntake = 0.045;
      efficiency = 0.78;
    } else if (consumer.role === 'predator') {
      pool = prey;
      totalIntake = 0.085;
      efficiency = 0.62;
    }
    if (!pool || pool.length === 0) continue;

    // Prefer compatible habitats first; fall back to any pool species so consumers are never stranded.
    const compat = pool.filter((r) =>
      habitatsCompatible(consumer.habitat, (species[r] as EcologySpeciesEntry).habitat),
    );
    const candidates = compat.length > 0 ? compat : pool;
    const count = Math.min(MAX_LINKS_PER_CONSUMER, candidates.length);
    const perLinkIntake = toQ16(totalIntake / count);
    const effQ16 = toQ16(efficiency);

    for (let k = 0; k < count; k++) {
      const resourceSlot = candidates[(s + k) % candidates.length] as number;
      if (resourceSlot === s) continue;
      links.push({
        consumerSlot: s,
        resourceSlot,
        intakeRateQ16: perLinkIntake,
        efficiencyQ16: effQ16,
      });
    }
  }

  const n = species.length;
  const roleIds = new Uint8Array(n);
  const habitatIds = new Uint8Array(n);
  const growthRateQ16 = new Uint16Array(n);
  const mortalityRateQ16 = new Uint16Array(n);
  const migrationRateQ16 = new Uint16Array(n);
  const carryingScaleQ16 = new Uint16Array(n);
  for (let i = 0; i < n; i++) {
    const e = species[i] as EcologySpeciesEntry;
    roleIds[i] = ECOLOGY_ROLE_ID[e.role];
    habitatIds[i] = HABITAT_ID[e.habitat];
  }
  const wasmPacked =
    quantiseFoodWebQ16Wasm(rawGrowth, growthRateQ16) &&
    quantiseFoodWebQ16Wasm(rawMort, mortalityRateQ16) &&
    quantiseFoodWebQ16Wasm(rawMig, migrationRateQ16) &&
    quantiseFoodWebQ16Wasm(rawCarry, carryingScaleQ16);
  if (!wasmPacked) {
    for (let i = 0; i < n; i++) {
      const e = species[i] as EcologySpeciesEntry;
      growthRateQ16[i] = e.growthRateQ16;
      mortalityRateQ16[i] = e.mortalityRateQ16;
      migrationRateQ16[i] = e.migrationRateQ16;
      carryingScaleQ16[i] = e.carryingScaleQ16;
    }
  }

  const m = links.length;
  const linkConsumer = new Uint8Array(m);
  const linkResource = new Uint8Array(m);
  const linkIntakeQ16 = new Uint16Array(m);
  const linkEfficiencyQ16 = new Uint16Array(m);
  for (let i = 0; i < m; i++) {
    const l = links[i] as FoodWebLink;
    linkConsumer[i] = l.consumerSlot;
    linkResource[i] = l.resourceSlot;
    linkIntakeQ16[i] = l.intakeRateQ16;
    linkEfficiencyQ16[i] = l.efficiencyQ16;
  }

  return {
    species,
    links,
    slotById,
    roleIds,
    habitatIds,
    growthRateQ16,
    mortalityRateQ16,
    migrationRateQ16,
    carryingScaleQ16,
    linkConsumer,
    linkResource,
    linkIntakeQ16,
    linkEfficiencyQ16,
  };
}

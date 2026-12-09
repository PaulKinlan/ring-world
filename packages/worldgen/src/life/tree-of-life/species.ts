// Biome/province-adapted species derivation and `PlantSpecies` projection (design 12).
import {
  provinceStyles as defaultProvinceStyles,
  type GroundcoverSpecies,
  type PlantShape,
  type PlantSpecies,
  type ProvinceStyleData,
  type Range,
  type TreeSpecies,
} from '@arcward/content';
import type { Rgb, Seed } from '@arcward/core';
import { clamp, lerp } from '@arcward/detmath';
import { deriveSeed, Pcg32 } from '@arcward/rng';
import { type Biosphere, jitterRgb, mixRgb } from './biosphere.ts';
import type { FloraBodyPlan, Habitat, Lineage, SurfaceKind, Symmetry } from './lineages.ts';
import {
  type BatchSpeciesRequest,
  tryDeriveSingleSpeciesWasm,
  tryDeriveSpeciesBatchWasm,
} from './wasm/runtime.ts';

export type EcologicalRole =
  | 'producer'
  | 'grazer'
  | 'browser'
  | 'predator'
  | 'scavenger'
  | 'pollinator'
  | 'decomposer'
  | 'filter-feeder';

/** Normalized habitat preferences `[0, 1]` consumed by assemblage fit and future ecology grids. */
export interface ClimateAffinity {
  readonly temperature: number;
  readonly moisture: number;
  readonly ruggedness: number;
}

/** Empty survival placeholders defined up front per design 12 until survival mechanics land. */
export interface SurvivalHooks {
  readonly edible: false;
  readonly dangerous: false;
  readonly drops: readonly string[];
}

/** A single adapted species descended from one lineage in the ring's tree of life. */
export interface Species {
  readonly id: string;
  readonly lineageIndex: number;
  readonly variantIndex: number;
  readonly styleId: string | null;
  readonly seed: Seed;
  readonly nameSeed: number;
  readonly kingdom: Lineage['kingdom'];
  readonly habitat: Habitat;
  readonly role: EcologicalRole;
  readonly surface: SurfaceKind;
  readonly symmetry: Symmetry;
  readonly baseColour: Rgb;
  readonly accentColour: Rgb;
  readonly sizeRangeM: Range;
  readonly climateAffinity: ClimateAffinity;
  readonly survival: SurvivalHooks;
  /** Present for terrestrial/wall producer flora compatible with `growTree` and placement. */
  readonly plant?: PlantSpecies;
}

const LAND_FAUNA_ROLES: readonly EcologicalRole[] = [
  'grazer',
  'browser',
  'predator',
  'scavenger',
  'pollinator',
  'decomposer',
];
const SEA_FAUNA_ROLES: readonly EcologicalRole[] = [
  'filter-feeder',
  'grazer',
  'predator',
  'scavenger',
  'decomposer',
];
const AIR_FAUNA_ROLES: readonly EcologicalRole[] = [
  'pollinator',
  'predator',
  'scavenger',
  'grazer',
];
const DRIFTER_ROLES: readonly EcologicalRole[] = [
  'filter-feeder',
  'producer',
  'pollinator',
  'grazer',
];

const EMPTY_SURVIVAL: SurvivalHooks = {
  edible: false,
  dangerous: false,
  drops: [],
};

const VALID_ID_RE = /^[a-z][a-z0-9-]*$/;
const DEFAULT_PROVINCE_STYLE_IDS: readonly string[] =
  defaultProvinceStyles.length > 0 ? defaultProvinceStyles.map((s) => s.id) : ['default'];

/** Normalizes a province style id to match `@arcward/content`'s plant-species slug schema. */
export function sanitizeSlug(raw: string): string {
  if (typeof raw !== 'string') return 'base';
  const lowered = raw
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!lowered) return 'base';
  return VALID_ID_RE.test(lowered) ? lowered : `s-${lowered}`;
}

function pickRole(lineage: Lineage, variantIndex: number, rng: Pcg32): EcologicalRole {
  if (lineage.kingdom === 'flora') {
    return variantIndex >= 2 && rng.nextFloat() < 0.25 ? 'decomposer' : 'producer';
  }
  const baseIdx = Number.isInteger(lineage.index) && lineage.index >= 0 ? lineage.index : 0;
  if (lineage.kingdom === 'drifters') {
    return DRIFTER_ROLES[(baseIdx + variantIndex) % DRIFTER_ROLES.length] as EcologicalRole;
  }
  const pool =
    lineage.habitat === 'sea'
      ? SEA_FAUNA_ROLES
      : lineage.habitat === 'air'
        ? AIR_FAUNA_ROLES
        : LAND_FAUNA_ROLES;
  return pool[
    (baseIdx + variantIndex + Math.floor(rng.nextFloat() * 2)) % pool.length
  ] as EcologicalRole;
}

function finiteOr(v: number, fallback: number): number {
  return Number.isFinite(v) ? v : fallback;
}

function styleTint(style: ProvinceStyleData | undefined): Rgb {
  const offsets = style?.paletteOffsets;
  const offset = offsets?.grass ?? offsets?.sand ?? offsets?.rock;
  if (!offset) return [0, 0, 0];
  return [
    clamp(finiteOr(offset[0], 0), -0.25, 0.25),
    clamp(finiteOr(offset[1], 0), -0.25, 0.25),
    clamp(finiteOr(offset[2], 0), -0.25, 0.25),
  ];
}

function applyTint(rgb: Rgb, tint: Rgb, weight: number): Rgb {
  return [
    clamp(rgb[0] + tint[0] * weight, 0.02, 0.96),
    clamp(rgb[1] + tint[1] * weight, 0.02, 0.96),
    clamp(rgb[2] + tint[2] * weight, 0.02, 0.96),
  ];
}

function rootingMaterials(ruggedness: number, waterAffinity: number): readonly string[] {
  const mats: string[] = [];
  if (ruggedness < 0.72) mats.push('grass');
  if (waterAffinity >= -0.15 || ruggedness < 0.45) mats.push('sand');
  if (ruggedness >= 0.42) mats.push('rock');
  if (ruggedness >= 0.78) mats.push('snow');
  return mats.length > 0 ? mats : ['grass', 'rock'];
}

function buildPlantSpecies(
  id: string,
  biosphere: Biosphere,
  lineage: Lineage,
  plan: FloraBodyPlan,
  variantIndex: number,
  style: ProvinceStyleData | undefined,
  baseColour: Rgb,
  accentColour: Rgb,
  ruggedness: number,
  moisture: number,
  rng: Pcg32,
): PlantSpecies {
  const isTree = variantIndex % 2 === 0;
  const styleIds = style ? [sanitizeSlug(style.id)] : DEFAULT_PROVINCE_STYLE_IDS.slice();
  const waterAffinity = clamp(moisture * 2 - 1, -1, 1);
  const materials = rootingMaterials(ruggedness, waterAffinity);
  const amp = clamp(finiteOr(style?.heightAmplitudeM ?? 320, 320), 40, 1200);
  const altMin = ruggedness > 0.65 ? Math.round(amp * 0.05) : 1;
  const altMax = Math.round(altMin + amp * lerp(0.95, 1.65, ruggedness));
  const barkColour = jitterRgb(plan.barkColour, rng, 0.025, 0.03, 0.8);
  const leafA = mixRgb(baseColour, accentColour, rng.range(0, 0.18));
  const leafB = mixRgb(accentColour, baseColour, rng.range(0, 0.18));
  const hardyFactor = lerp(1.0, 0.62, ruggedness);
  const heightScale = finiteOr(biosphere.heightScale, 1);
  const diversity = clamp(finiteOr(biosphere.diversityFactor, 0.7), 0, 1);

  if (!isTree) {
    const lo = clamp(
      rng.range(0.14, 0.42) * lerp(0.8, 1.25, clamp(heightScale, 0.5, 2.0)),
      0.08,
      1.4,
    );
    const hi = clamp(lo * rng.range(1.6, 2.9), lo + 0.05, 2.8);
    const groundcover: GroundcoverSpecies = {
      id,
      kind: 'groundcover',
      provinceStyles: styleIds,
      materials,
      slopeMaxDeg: clamp(Math.round(lerp(28, 46, ruggedness)), 10, 80),
      altitudeM: [altMin, altMax],
      waterAffinity,
      densityPerHa: Math.max(
        250,
        Math.round(lerp(6_000, 26_000, diversity * (0.4 + 0.6 * moisture))),
      ),
      clumping: clamp(rng.range(0.2, 0.78) + (1 - moisture) * 0.12, 0, 1),
      heightM: [lo, hi],
      barkColour,
      leafColours: [leafA, leafB],
    };
    return groundcover;
  }

  const baseLo = finiteOr(lineage.sizeRangeM?.[0] ?? 4, 4);
  const baseHi = finiteOr(lineage.sizeRangeM?.[1] ?? baseLo * 1.6, baseLo * 1.6);
  const lo = clamp(baseLo * hardyFactor * rng.range(0.88, 1.08), 1.0, 56);
  const hi = clamp(baseHi * hardyFactor * rng.range(0.92, 1.12), lo + 0.6, 96);
  const angleSpread = lerp(1.0, 0.78, ruggedness);
  const angleLo = clamp(
    finiteOr(plan.branchAngleDeg?.[0] ?? 30, 30) * angleSpread + rng.range(-3, 3),
    12,
    68,
  );
  const angleHi = clamp(
    finiteOr(plan.branchAngleDeg?.[1] ?? 48, 48) * angleSpread + rng.range(-3, 3),
    angleLo + 4,
    84,
  );
  const bMin = clamp(Math.round(finiteOr(plan.branchesPerNode?.[0] ?? 2, 2)), 1, 3);
  const bMax = clamp(Math.round(finiteOr(plan.branchesPerNode?.[1] ?? bMin, bMin)), bMin, 4);
  const shape: PlantShape = {
    trunkTaper: clamp(finiteOr(plan.trunkTaper, 0.6) + rng.range(-0.04, 0.04), 0.15, 0.95),
    branchAngleDeg: [angleLo, angleHi],
    branchesPerNode: [bMin, bMax],
    lengthRatio: clamp(finiteOr(plan.lengthRatio, 0.68) * lerp(1.0, 0.9, ruggedness), 0.3, 0.92),
    levels: clamp(Math.round(finiteOr(plan.levels, 3)), 2, 4),
    gravitropism: clamp(
      finiteOr(plan.gravitropism, 0.1) + ruggedness * 0.1 + rng.range(-0.08, 0.08),
      -0.95,
      0.95,
    ),
    crown: plan.crown,
    leaf: plan.leaf,
    leafSizeM: clamp(finiteOr(plan.leafSizeM, 1.0) * lerp(0.75, 1.18, moisture), 0.2, 3.2),
    leafDensity: clamp(finiteOr(plan.leafDensity, 0.7) * lerp(0.65, 1.0, moisture), 0.2, 1.0),
  };
  const tree: TreeSpecies = {
    id,
    kind: 'tree',
    provinceStyles: styleIds,
    materials,
    slopeMaxDeg: clamp(Math.round(lerp(22, 42, ruggedness)), 8, 75),
    altitudeM: [altMin, altMax],
    waterAffinity,
    densityPerHa: Math.max(6, Math.round(lerp(18, 96, diversity * (0.35 + 0.65 * moisture)))),
    clumping: clamp(rng.range(0.18, 0.72) + (1 - diversity) * 0.18, 0, 1),
    heightM: [lo, hi],
    barkColour,
    leafColours: [leafA, leafB],
    shape,
  };
  return tree;
}

/**
 * Derives one biome-adapted species strictly from
 * `deriveSeed(lineage.seed, 'species', variantIndex, style?.id ?? 'base')`.
 */
export function deriveSpecies(
  biosphere: Biosphere,
  lineage: Lineage,
  variantIndex: number,
  style?: ProvinceStyleData,
): Species {
  if (!biosphere || typeof biosphere !== 'object') {
    throw new RangeError('deriveSpecies: biosphere must be an object');
  }
  if (!lineage || typeof lineage !== 'object' || typeof lineage.seed !== 'bigint') {
    throw new RangeError('deriveSpecies: lineage must be an object with a bigint seed');
  }
  if (!Number.isInteger(variantIndex) || variantIndex < 0) {
    throw new RangeError(
      `deriveSpecies: variantIndex must be a non-negative integer, got ${variantIndex}`,
    );
  }
  const wasm = tryDeriveSingleSpeciesWasm(
    biosphere,
    lineage,
    variantIndex,
    style,
    DEFAULT_PROVINCE_STYLE_IDS,
  );
  if (wasm) return wasm;
  return deriveSpeciesScalar(biosphere, lineage, variantIndex, style);
}

/** Batch-derives base and province-specialist species for `generateTreeOfLife`. */
export function deriveTreeSpeciesBatch(
  biosphere: Biosphere,
  lineages: readonly Lineage[],
  landFlora: readonly Lineage[],
  styles: readonly ProvinceStyleData[],
  lineagesInWasmMem: boolean,
): { species: Species[]; flora: PlantSpecies[] } {
  const requests: BatchSpeciesRequest[] = [];
  for (let i = 0; i < lineages.length; i++) {
    const lineage = lineages[i] as Lineage;
    requests.push(
      { lineageSlot: i, lineage, variantIndex: 0, styleSlot: 0, style: undefined },
      { lineageSlot: i, lineage, variantIndex: 1, styleSlot: 0, style: undefined },
    );
  }
  const primaryFlora = landFlora[0];
  if (primaryFlora && landFlora.length > 0) {
    const landIndices = landFlora.map((l) => l.index);
    for (let s = 0; s < styles.length; s++) {
      const style = styles[s] as ProvinceStyleData;
      const clade = landFlora[s % landFlora.length] ?? primaryFlora;
      const cladeSlot = landIndices[s % landIndices.length] ?? primaryFlora.index;
      requests.push(
        { lineageSlot: cladeSlot, lineage: clade, variantIndex: 0, styleSlot: s + 1, style },
        { lineageSlot: cladeSlot, lineage: clade, variantIndex: 1, styleSlot: s + 1, style },
      );
    }
  }

  const batch = tryDeriveSpeciesBatchWasm(
    biosphere,
    lineages,
    styles,
    requests,
    DEFAULT_PROVINCE_STYLE_IDS,
    lineagesInWasmMem,
  );
  if (batch) {
    const flora: PlantSpecies[] = [];
    for (let i = 0; i < batch.length; i++) {
      const p = batch[i]?.plant;
      if (p) flora.push(p);
    }
    return { species: batch, flora };
  }

  const species: Species[] = [];
  const flora: PlantSpecies[] = [];
  for (let i = 0; i < requests.length; i++) {
    const r = requests[i];
    if (!r) continue;
    const sp = deriveSpeciesScalar(biosphere, r.lineage, r.variantIndex, r.style);
    species.push(sp);
    if (sp.plant) flora.push(sp.plant);
  }
  return { species, flora };
}

function deriveSpeciesScalar(
  biosphere: Biosphere,
  lineage: Lineage,
  variantIndex: number,
  style?: ProvinceStyleData,
): Species {
  const styleKey = style?.id ?? 'base';
  const seed = deriveSeed(lineage.seed, 'species', variantIndex, styleKey);
  const rng = new Pcg32(seed);
  const nameSeed = rng.nextU32();
  const role = pickRole(lineage, variantIndex, rng);
  const ruggedness = style
    ? clamp(
        finiteOr(style.ridgeWeight, 0) * 0.7 +
          clamp(finiteOr(style.heightAmplitudeM, 0) / 800, 0, 1) * 0.3,
        0,
        1,
      )
    : clamp(lineage.habitat === 'wall' ? rng.range(0.65, 0.95) : rng.range(0.1, 0.65), 0, 1);
  const aquaticFraction = clamp(finiteOr(biosphere.aquaticFraction, 0.35), 0, 1);
  const strangeness = clamp(finiteOr(biosphere.strangeness, 0.2), 0, 1);
  const moisture = clamp(
    lerp(0.22, 0.88, aquaticFraction) + rng.range(-0.22, 0.22) - ruggedness * 0.14,
    0.05,
    0.98,
  );
  const temperature = clamp(rng.range(0.18, 0.88) - ruggedness * 0.18, 0.05, 0.98);
  const mutation = lerp(0.015, 0.055, strangeness);
  const tint = styleTint(style);
  const baseColour = applyTint(jitterRgb(lineage.baseColour, rng, mutation), tint, 0.18);
  const accentColour = applyTint(jitterRgb(lineage.accentColour, rng, mutation), tint, 0.18);
  const id = style
    ? `${lineage.id}-v${variantIndex}-${sanitizeSlug(style.id)}`
    : `${lineage.id}-v${variantIndex}`;
  const isTerrestrialFlora =
    lineage.kingdom === 'flora' &&
    lineage.floraPlan !== undefined &&
    role === 'producer' &&
    (lineage.habitat === 'land' || lineage.habitat === 'wall');

  const plant = isTerrestrialFlora
    ? buildPlantSpecies(
        id,
        biosphere,
        lineage,
        lineage.floraPlan,
        variantIndex,
        style,
        baseColour,
        accentColour,
        ruggedness,
        moisture,
        rng,
      )
    : undefined;

  let sizeRangeM: Range;
  if (plant) {
    sizeRangeM = plant.heightM;
  } else {
    const baseLo = finiteOr(lineage.sizeRangeM?.[0] ?? 1.0, 1.0);
    const baseHi = finiteOr(lineage.sizeRangeM?.[1] ?? baseLo * 1.5, baseLo * 1.5);
    const sLo = clamp(baseLo * rng.range(0.85, 1.12), 0.1, 56);
    const sHi = clamp(baseHi * rng.range(0.88, 1.15), sLo + 0.1, 96);
    sizeRangeM = [sLo, sHi];
  }

  const base: Species = {
    id,
    lineageIndex: lineage.index,
    variantIndex,
    styleId: style ? style.id : null,
    seed,
    nameSeed,
    kingdom: lineage.kingdom,
    habitat: lineage.habitat,
    role,
    surface: lineage.surface,
    symmetry: lineage.symmetry,
    baseColour,
    accentColour,
    sizeRangeM,
    climateAffinity: { temperature, moisture, ruggedness },
    survival: EMPTY_SURVIVAL,
  };
  return plant ? { ...base, plant } : base;
}

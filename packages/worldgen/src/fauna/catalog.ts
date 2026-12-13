// Deterministic fauna lineage/species catalog descended from `worldgen-tree-of-life`
// (docs/tasks/worldgen-fauna.md, design 01 & 12). Zero string branching on open ids.
import type { Condition, Rgb, RingSpec } from '@arcward/core';
import { clamp, lerp } from '@arcward/detmath';
import { deriveSeed, Pcg32 } from '@arcward/rng';
import {
  type DuskResponse,
  generateTreeOfLife,
  type Lineage,
  type Species,
  type SurfaceKind,
  type TreeOfLife,
} from '../life/tree-of-life/index.ts';
import { type DeriveMorphologyInput, deriveMorphologyGenome } from './morphology-genome.ts';
import type {
  ActivityCycle,
  FaunaBodyPlan,
  FaunaCatalog,
  FaunaCatalogOptions,
  FaunaSpecies,
  FaunaSurface,
} from './types.ts';

const MIN_FAUNA_ALBEDO = 0.02;
const MAX_FAUNA_ALBEDO = 0.65;

const ACTIVITIES: readonly ActivityCycle[] = ['diurnal', 'crepuscular', 'nocturnal', 'continuous'];

function groundAlbedo(rgb: Rgb): Rgb {
  return [
    Number.isFinite(rgb[0]) ? clamp(rgb[0], MIN_FAUNA_ALBEDO, MAX_FAUNA_ALBEDO) : 0.25,
    Number.isFinite(rgb[1]) ? clamp(rgb[1], MIN_FAUNA_ALBEDO, MAX_FAUNA_ALBEDO) : 0.25,
    Number.isFinite(rgb[2]) ? clamp(rgb[2], MIN_FAUNA_ALBEDO, MAX_FAUNA_ALBEDO) : 0.25,
  ];
}

function quantizeLimbCount(
  rawLimbs: number,
  bodyPlan: FaunaBodyPlan,
  rng: Pcg32,
): 0 | 2 | 4 | 6 | 8 {
  if (bodyPlan === 'glider') {
    return rawLimbs >= 4 && rng.nextFloat() < 0.3 ? 4 : 2;
  }
  if (bodyPlan === 'shoaler') {
    if (rawLimbs <= 1) return 0;
    return rawLimbs >= 4 ? 4 : 2;
  }
  if (bodyPlan === 'grazer') {
    if (rawLimbs >= 6) return 6;
    if (rawLimbs === 2) return 2;
    return 4;
  }
  if (bodyPlan === 'burrower') {
    if (rawLimbs <= 0) return 0;
    if (rawLimbs >= 8) return 8;
    if (rawLimbs >= 6) return 6;
    return 4;
  }
  return rng.nextFloat() < 0.55 ? 4 : 6;
}

function mapSurface(rawSurface: SurfaceKind, bodyPlan: FaunaBodyPlan, rng: Pcg32): FaunaSurface {
  if (bodyPlan === 'construct') return 'ceramic';
  if (bodyPlan === 'glider') {
    if (rawSurface === 'chitin') return rng.nextFloat() < 0.6 ? 'chitin' : 'feather';
    return rng.nextFloat() < 0.78 ? 'feather' : 'fur';
  }
  if (bodyPlan === 'shoaler') {
    if (rawSurface === 'chitin') return 'chitin';
    return 'scale';
  }
  if (rawSurface === 'fur' || rawSurface === 'scale' || rawSurface === 'chitin') {
    return rawSurface;
  }
  return bodyPlan === 'burrower' ? 'chitin' : rng.nextFloat() < 0.5 ? 'fur' : 'scale';
}

function pickBodyPlan(sp: Species, rng: Pcg32): FaunaBodyPlan {
  if (sp.habitat === 'sea') return 'shoaler';
  if (sp.habitat === 'air') return 'glider';
  if (sp.habitat === 'wall') {
    return rng.nextFloat() < 0.55 ? 'glider' : 'burrower';
  }
  if (sp.role === 'decomposer' || sp.role === 'scavenger') {
    return rng.nextFloat() < 0.7 ? 'burrower' : 'grazer';
  }
  return rng.nextFloat() < 0.28 ? 'burrower' : 'grazer';
}

function pickActivity(
  duskResponse: DuskResponse,
  bodyPlan: FaunaBodyPlan,
  rng: Pcg32,
): ActivityCycle {
  if (bodyPlan === 'construct') return 'continuous';
  const r = rng.nextFloat();
  if (duskResponse === 'sharp') {
    if (r < 0.42) return 'crepuscular';
    if (r < 0.74) return 'diurnal';
    if (r < 0.92) return 'nocturnal';
    return 'continuous';
  }
  if (duskResponse === 'erratic') {
    if (r < 0.45) return 'continuous';
    if (r < 0.78) return 'nocturnal';
    return 'crepuscular';
  }
  if (r < 0.48) return 'diurnal';
  if (r < 0.74) return 'crepuscular';
  if (r < 0.92) return 'nocturnal';
  return ACTIVITIES[3] as ActivityCycle;
}

function proportionsForPlan(
  bodyPlan: FaunaBodyPlan,
  sizeMinM: number,
  sizeMaxM: number,
  gravityScale: number,
  rng: Pcg32,
): {
  bodyLengthM: number;
  shoulderHeightM: number;
  cruiseSpeedMps: number;
  herdSize: readonly [number, number];
} {
  const safeMin = Number.isFinite(sizeMinM) && sizeMinM > 0 ? sizeMinM : 0.8;
  const safeMax = Number.isFinite(sizeMaxM) && sizeMaxM > 0 ? sizeMaxM : 2.2;
  const safeGrav = Number.isFinite(gravityScale) && gravityScale > 0 ? gravityScale : 1;
  const spanBias = clamp(lerp(0.6, 1.4, rng.nextFloat()) * lerp(safeMin, safeMax, 0.5), 0.3, 6.0);
  const lengthScale = lerp(1, safeGrav, 0.35);

  switch (bodyPlan) {
    case 'grazer': {
      const baseLen = clamp(lerp(1.2, 3.8, clamp(spanBias / 4, 0, 1)), 0.9, 4.5);
      const baseShoulder = clamp(baseLen * rng.range(0.55, 0.85), 0.5, 3.2);
      const minC = Math.round(rng.range(3, 6));
      const maxC = clamp(minC + Math.round(rng.range(4, 14)), minC, 32);
      return {
        bodyLengthM: baseLen * lengthScale,
        shoulderHeightM: baseShoulder * safeGrav,
        cruiseSpeedMps: clamp(rng.range(2.2, 5.4) * lerp(0.85, 1.15, safeGrav), 1.5, 8.0),
        herdSize: [minC, maxC],
      };
    }
    case 'glider': {
      const baseLen = clamp(lerp(0.7, 2.8, clamp(spanBias / 4, 0, 1)), 0.55, 3.6);
      const baseShoulder = clamp(baseLen * rng.range(0.28, 0.44), 0.2, 1.6);
      const minC = Math.round(rng.range(4, 9));
      const maxC = clamp(minC + Math.round(rng.range(6, 18)), minC, 42);
      return {
        bodyLengthM: baseLen * lengthScale,
        shoulderHeightM: baseShoulder * safeGrav,
        cruiseSpeedMps: clamp(rng.range(8.5, 17.5), 6.0, 24.0),
        herdSize: [minC, maxC],
      };
    }
    case 'shoaler': {
      const baseLen = clamp(lerp(0.45, 2.1, clamp(spanBias / 4, 0, 1)), 0.35, 3.0);
      const baseShoulder = clamp(baseLen * rng.range(0.24, 0.42), 0.16, 1.2);
      const minC = Math.round(rng.range(6, 14));
      const maxC = clamp(minC + Math.round(rng.range(10, 28)), minC, 64);
      return {
        bodyLengthM: baseLen * lengthScale,
        shoulderHeightM: baseShoulder * safeGrav,
        cruiseSpeedMps: clamp(rng.range(2.4, 6.2), 1.5, 9.0),
        herdSize: [minC, maxC],
      };
    }
    case 'burrower': {
      const baseLen = clamp(lerp(0.4, 1.5, clamp(spanBias / 3, 0, 1)), 0.3, 1.8);
      const baseShoulder = clamp(baseLen * rng.range(0.3, 0.48), 0.14, 0.9);
      const minC = Math.round(rng.range(1, 3));
      const maxC = clamp(minC + Math.round(rng.range(2, 6)), minC, 12);
      return {
        bodyLengthM: baseLen * lengthScale,
        shoulderHeightM: baseShoulder * safeGrav,
        cruiseSpeedMps: clamp(rng.range(1.2, 3.2), 0.8, 5.0),
        herdSize: [minC, maxC],
      };
    }
    default: {
      const baseLen = clamp(rng.range(1.3, 2.2), 1.0, 2.6);
      const baseShoulder = clamp(baseLen * rng.range(0.55, 0.78), 0.7, 1.9);
      const minC = 1;
      const maxC = Math.round(rng.range(2, 3));
      return {
        bodyLengthM: baseLen * lengthScale,
        shoulderHeightM: baseShoulder * safeGrav,
        cruiseSpeedMps: rng.range(2.0, 3.5),
        herdSize: [minC, maxC],
      };
    }
  }
}

function buildFaunaSpecies(
  id: number,
  speciesKey: string,
  lineageId: number,
  nameSeed: number,
  bodyPlan: FaunaBodyPlan,
  surface: FaunaSurface,
  limbCount: 0 | 2 | 4 | 6 | 8,
  sizeRange: readonly [number, number],
  gravityScale: number,
  baseRgb: Rgb,
  accentRgb: Rgb,
  ancestry: Omit<DeriveMorphologyInput, 'fauna'>,
  preferredTemp: number,
  preferredMoisture: number,
  ecologySpeciesId: string | null,
  rng: Pcg32,
): FaunaSpecies {
  const props = proportionsForPlan(bodyPlan, sizeRange[0], sizeRange[1], gravityScale, rng);
  const fauna = {
    id,
    speciesKey,
    lineageId,
    nameSeed,
    bodyPlan,
    surface,
    limbCount,
    bodyLengthM: props.bodyLengthM,
    shoulderHeightM: props.shoulderHeightM,
    cruiseSpeedMps: props.cruiseSpeedMps,
    herdSize: props.herdSize,
    baseRgb: groundAlbedo(baseRgb),
    accentRgb: groundAlbedo(accentRgb),
    activityCycle: pickActivity(ancestry.biosphere.duskResponse, bodyPlan, rng),
    preferredTemp: Number.isFinite(preferredTemp) ? clamp(preferredTemp, 0, 1) : 0.5,
    preferredMoisture: Number.isFinite(preferredMoisture) ? clamp(preferredMoisture, 0, 1) : 0.5,
    seasonPeak: rng.nextFloat(),
    ecologySpeciesId,
  };
  return { ...fauna, morphology: deriveMorphologyGenome({ ...ancestry, fauna }) };
}

function constructPalette(condition: Condition, rng: Pcg32): { base: Rgb; accent: Rgb } {
  const rustShift = condition === 'wrecked' ? 0.14 : condition === 'failing' ? 0.08 : 0.02;
  const base: Rgb = [
    clamp(0.36 + rustShift + rng.range(-0.04, 0.05), MIN_FAUNA_ALBEDO, MAX_FAUNA_ALBEDO),
    clamp(0.34 - rustShift * 0.4 + rng.range(-0.04, 0.04), MIN_FAUNA_ALBEDO, MAX_FAUNA_ALBEDO),
    clamp(0.31 - rustShift * 0.7 + rng.range(-0.04, 0.04), MIN_FAUNA_ALBEDO, MAX_FAUNA_ALBEDO),
  ];
  const accent: Rgb = [
    clamp(0.14 + rustShift * 0.8 + rng.range(0, 0.08), MIN_FAUNA_ALBEDO, MAX_FAUNA_ALBEDO),
    clamp(0.32 - rustShift + rng.range(-0.04, 0.05), MIN_FAUNA_ALBEDO, MAX_FAUNA_ALBEDO),
    clamp(0.38 - rustShift * 1.1 + rng.range(-0.04, 0.05), MIN_FAUNA_ALBEDO, MAX_FAUNA_ALBEDO),
  ];
  return { base, accent };
}

/**
 * Generates the deterministic ring-wide fauna catalog descended from `generateTreeOfLife(spec)`,
 * scaling anatomical height proportions to `spec.gravityG` (`(g / g0)^(-1/3)`), grounding all
 * albedos within `[0.02, 0.65]`, and linking maintenance constructs to `spec.condition`.
 */
export function generateFaunaCatalog(spec: RingSpec, opts: FaunaCatalogOptions = {}): FaunaCatalog {
  const tree: TreeOfLife = generateTreeOfLife(spec, opts);
  const { biosphere } = tree;
  const gravityScale =
    Number.isFinite(biosphere.heightScale) && biosphere.heightScale > 0 ? biosphere.heightScale : 1;

  const list: FaunaSpecies[] = [];
  const hasPlan = new Set<FaunaBodyPlan>();
  const lineageByIdx = new Map<number, Lineage>();
  for (let i = 0; i < tree.lineages.length; i++) {
    const lin = tree.lineages[i] as Lineage;
    lineageByIdx.set(lin.index, lin);
  }

  for (let i = 0; i < tree.species.length; i++) {
    const sp = tree.species[i] as Species;
    if (sp.kingdom === 'flora') continue;
    const lineage = lineageByIdx.get(sp.lineageIndex);
    const rng = new Pcg32(deriveSeed(sp.seed, 'fauna-species'));
    const bodyPlan = pickBodyPlan(sp, rng);
    const surface = mapSurface(sp.surface, bodyPlan, rng);
    const rawLimbs = lineage ? lineage.limbCount : 4;
    const limbCount = quantizeLimbCount(rawLimbs, bodyPlan, rng);
    const id = list.length;
    hasPlan.add(bodyPlan);
    const unscaledSize: readonly [number, number] = [
      sp.sizeRangeM[0] / gravityScale,
      sp.sizeRangeM[1] / gravityScale,
    ];
    list.push(
      buildFaunaSpecies(
        id,
        sp.id,
        sp.lineageIndex,
        sp.nameSeed,
        bodyPlan,
        surface,
        limbCount,
        unscaledSize,
        gravityScale,
        sp.baseColour,
        sp.accentColour,
        { spec, biosphere, lineage, species: sp },
        sp.climateAffinity.temperature,
        sp.climateAffinity.moisture,
        sp.id,
        rng,
      ),
    );
  }

  // Ensure every ring provides at least one native clade per biological habitat body plan
  // (drawn from the same biosphere seed and clade palette so no habitat slice stays unpopulated).
  const ensuredPlans: readonly FaunaBodyPlan[] = ['grazer', 'glider', 'burrower', 'shoaler'];
  for (let p = 0; p < ensuredPlans.length; p++) {
    const plan = ensuredPlans[p] as FaunaBodyPlan;
    if (hasPlan.has(plan)) continue;
    const seed = deriveSeed(biosphere.seed, 'fauna-clade', plan);
    const rng = new Pcg32(seed);
    const templateLin =
      tree.lineages.length > 0 ? tree.lineages[p % tree.lineages.length] : undefined;
    const fallbackBase: Rgb = [0.35, 0.32, 0.28];
    const fallbackAccent: Rgb = [0.22, 0.38, 0.4];
    const surface: FaunaSurface =
      plan === 'glider'
        ? 'feather'
        : plan === 'shoaler'
          ? 'scale'
          : plan === 'burrower'
            ? 'chitin'
            : 'fur';
    const limbCount = quantizeLimbCount(4, plan, rng);
    const id = list.length;
    list.push(
      buildFaunaSpecies(
        id,
        `fauna-${plan}-base`,
        templateLin ? templateLin.index : 0,
        rng.nextU32(),
        plan,
        surface,
        limbCount,
        [0.8, 2.2],
        gravityScale,
        templateLin ? templateLin.baseColour : fallbackBase,
        templateLin ? templateLin.accentColour : fallbackAccent,
        { spec, biosphere, lineage: templateLin, species: undefined },
        rng.range(0.25, 0.75),
        rng.range(0.25, 0.75),
        null,
        rng,
      ),
    );
  }

  // Ancient builder maintenance construct tied to `spec.condition`.
  const constructSeed = deriveSeed(biosphere.seed, 'fauna-construct');
  const constructRng = new Pcg32(constructSeed);
  const cPal = constructPalette(spec.condition, constructRng);
  const constructId = list.length;
  list.push(
    buildFaunaSpecies(
      constructId,
      `construct-${spec.condition}`,
      0,
      constructRng.nextU32(),
      'construct',
      'ceramic',
      quantizeLimbCount(4, 'construct', constructRng),
      [1.3, 2.0],
      gravityScale,
      cPal.base,
      cPal.accent,
      { spec, biosphere, lineage: undefined, species: undefined },
      0.5,
      0.5,
      null,
      constructRng,
    ),
  );

  const landIds: number[] = [];
  const seaIds: number[] = [];
  const airIds: number[] = [];
  const constructIds: number[] = [];
  for (let i = 0; i < list.length; i++) {
    const sp = list[i] as FaunaSpecies;
    if (sp.bodyPlan === 'shoaler') seaIds.push(sp.id);
    else if (sp.bodyPlan === 'glider') airIds.push(sp.id);
    else if (sp.bodyPlan === 'construct') constructIds.push(sp.id);
    else landIds.push(sp.id);
  }

  return {
    ringKey: biosphere.ringKey,
    seed: biosphere.seed,
    strangeness: biosphere.strangeness,
    gravityG: spec.gravityG,
    gravityScale,
    condition: spec.condition,
    species: list,
    landIds,
    seaIds,
    airIds,
    constructIds,
  };
}

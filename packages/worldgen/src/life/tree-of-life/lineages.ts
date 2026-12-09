// Independent branching clade derivation for a ring's native tree of life (design 12).
import type { PlantCrown, PlantLeaf, Range } from '@arcward/content';
import type { Rgb, Seed } from '@arcward/core';
import { clamp, lerp } from '@arcward/detmath';
import { deriveSeed, Pcg32 } from '@arcward/rng';
import { type Biosphere, jitterRgb, type KingdomId, rotateLinearHue } from './biosphere.ts';
import { tryDeriveLineagesWasm } from './wasm/runtime.ts';

export type Habitat = 'sea' | 'land' | 'air' | 'wall';
export type SurfaceKind = 'bark' | 'scale' | 'fur' | 'chitin' | 'glassy';
export type Symmetry = 'bilateral' | 'radial' | 'spiral';
export type Gait = 'sessile' | 'drift' | 'walk' | 'crawl' | 'swim' | 'wing';

const CROWNS: readonly PlantCrown[] = ['round', 'cone', 'umbrella', 'column', 'weeping'];
const LEAVES: readonly PlantLeaf[] = ['card', 'needle', 'frond'];
const FLORA_SURFACES: readonly SurfaceKind[] = ['bark', 'chitin', 'glassy'];
const FAUNA_SURFACES: readonly SurfaceKind[] = ['scale', 'fur', 'chitin', 'glassy'];
const DRIFTER_SURFACES: readonly SurfaceKind[] = ['glassy', 'chitin', 'fur'];
const SYMMETRIES: readonly Symmetry[] = ['bilateral', 'radial', 'spiral'];

/** Ancestral botanical silhouette plan inherited and varied across descendant flora species. */
export interface FloraBodyPlan {
  readonly crown: PlantCrown;
  readonly leaf: PlantLeaf;
  readonly trunkTaper: number;
  readonly branchAngleDeg: Range;
  readonly branchesPerNode: Range;
  readonly lengthRatio: number;
  readonly levels: number;
  readonly gravitropism: number;
  readonly leafSizeM: number;
  readonly leafDensity: number;
  readonly barkColour: Rgb;
}

/** One evolutionary clade rooted inside a ring's native tree of life. */
export interface Lineage {
  readonly id: string;
  readonly index: number;
  readonly parentIndex: number | null;
  readonly depth: number;
  readonly seed: Seed;
  readonly nameSeed: number;
  readonly kingdom: KingdomId;
  readonly habitat: Habitat;
  readonly surface: SurfaceKind;
  readonly symmetry: Symmetry;
  readonly baseColour: Rgb;
  readonly accentColour: Rgb;
  readonly sizeRangeM: Range;
  readonly limbCount: number;
  readonly gait: Gait;
  readonly floraPlan?: FloraBodyPlan;
}

function rootCountFor(lineageCount: number): number {
  return clamp(Math.floor(lineageCount / 3), 2, 4);
}

function pickHabitat(rng: Pcg32, aquaticFraction: number, kingdom: KingdomId): Habitat {
  if (kingdom === 'drifters') return rng.nextFloat() < 0.78 ? 'air' : 'sea';
  const r = rng.nextFloat();
  const seaCut = clamp(aquaticFraction * 0.55, 0.08, 0.55);
  if (r < seaCut) return 'sea';
  if (r < seaCut + 0.52) return 'land';
  if (kingdom === 'fauna' && r < seaCut + 0.78) return 'air';
  return 'wall';
}

function gaitFor(kingdom: KingdomId, habitat: Habitat, rng: Pcg32): Gait {
  if (kingdom === 'flora') return 'sessile';
  if (kingdom === 'drifters') return 'drift';
  switch (habitat) {
    case 'sea':
      return 'swim';
    case 'air':
      return 'wing';
    case 'wall':
      return 'crawl';
    case 'land':
      return rng.nextFloat() < 0.7 ? 'walk' : 'crawl';
  }
}

function limbCountFor(
  kingdom: KingdomId,
  habitat: Habitat,
  strangeness: number,
  rng: Pcg32,
): number {
  if (kingdom === 'flora') return 0;
  if (kingdom === 'drifters') return Math.floor(rng.range(0, 4 + strangeness * 6));
  if (habitat === 'sea') return rng.nextFloat() < 0.5 ? 2 : 4;
  if (strangeness < 0.45) return habitat === 'wall' ? 6 : 4;
  const extraPairs = Math.floor(rng.nextFloat() * (1 + strangeness * 3));
  return 2 + extraPairs * 2;
}

function baseFloraPlan(biosphere: Biosphere, rng: Pcg32): FloraBodyPlan {
  const angleLo = rng.range(20, 44);
  const angleHi = clamp(angleLo + rng.range(10, 24), angleLo + 4, 78);
  const bMin = rng.nextFloat() < 0.7 ? 2 : 3;
  const bMax = clamp(bMin + (rng.nextFloat() < 0.65 ? 1 : 0), bMin, 4);
  return {
    crown: rng.pick(CROWNS),
    leaf: rng.pick(LEAVES),
    trunkTaper: clamp(rng.range(0.42, 0.76), 0.15, 0.95),
    branchAngleDeg: [angleLo, angleHi],
    branchesPerNode: [bMin, bMax],
    lengthRatio: clamp(rng.range(0.56, 0.78), 0.3, 0.92),
    levels: Math.floor(rng.range(2, 4.99)),
    gravitropism: clamp(rng.range(-0.45, 0.58), -0.9, 0.9),
    leafSizeM: clamp(rng.range(0.55, 1.55) * lerp(0.85, 1.15, biosphere.strangeness), 0.2, 3.0),
    leafDensity: clamp(rng.range(0.48, 0.95), 0.2, 1.0),
    barkColour: jitterRgb(
      biosphere.barkBaseRgb,
      rng,
      lerp(0.04, 0.11, biosphere.strangeness),
      0.03,
      0.78,
    ),
  };
}

function mutateFloraPlan(parent: FloraBodyPlan, strangeness: number, rng: Pcg32): FloraBodyPlan {
  const drift = lerp(0.06, 0.18, strangeness);
  const angleShift = rng.range(-8, 8) * (0.5 + strangeness);
  const angleLo = clamp(parent.branchAngleDeg[0] + angleShift, 14, 64);
  const angleSpan = clamp(
    parent.branchAngleDeg[1] - parent.branchAngleDeg[0] + rng.range(-4, 4),
    6,
    30,
  );
  const angleHi = clamp(angleLo + angleSpan, angleLo + 4, 82);
  const bMin = parent.branchesPerNode[0];
  const bMax = parent.branchesPerNode[1];
  const levelStep =
    rng.nextFloat() < 0.2 + strangeness * 0.2 ? (rng.nextFloat() < 0.5 ? -1 : 1) : 0;
  return {
    crown: rng.nextFloat() < 0.15 + strangeness * 0.25 ? rng.pick(CROWNS) : parent.crown,
    leaf: rng.nextFloat() < 0.1 + strangeness * 0.2 ? rng.pick(LEAVES) : parent.leaf,
    trunkTaper: clamp(parent.trunkTaper + rng.range(-drift, drift) * 0.5, 0.15, 0.95),
    branchAngleDeg: [angleLo, angleHi],
    branchesPerNode: [bMin, bMax],
    lengthRatio: clamp(parent.lengthRatio + rng.range(-drift, drift) * 0.45, 0.3, 0.92),
    levels: clamp(parent.levels + levelStep, 2, 4),
    gravitropism: clamp(parent.gravitropism + rng.range(-drift, drift), -0.95, 0.95),
    leafSizeM: clamp(parent.leafSizeM * (1 + rng.range(-drift, drift)), 0.2, 3.2),
    leafDensity: clamp(parent.leafDensity + rng.range(-drift, drift) * 0.6, 0.2, 1.0),
    barkColour: jitterRgb(parent.barkColour, rng, lerp(0.02, 0.06, strangeness), 0.03, 0.8),
  };
}

function sizeRangeFor(kingdom: KingdomId, heightScale: number, rng: Pcg32): Range {
  if (kingdom === 'flora') {
    const lo = clamp(rng.range(4, 14) * heightScale, 0.8, 48);
    const hi = clamp(lo * rng.range(1.45, 2.25), lo + 0.5, 90);
    return [lo, hi];
  }
  if (kingdom === 'drifters') {
    const lo = clamp(rng.range(1.2, 8) * heightScale, 0.4, 36);
    const hi = clamp(lo * rng.range(1.4, 2.4), lo + 0.3, 72);
    return [lo, hi];
  }
  const lo = clamp(rng.range(0.25, 2.8) * heightScale, 0.1, 14);
  const hi = clamp(lo * rng.range(1.3, 2.1), lo + 0.1, 24);
  return [lo, hi];
}

function rootDescriptor(
  biosphere: Biosphere,
  index: number,
  rng: Pcg32,
): { kingdom: KingdomId; habitat: Habitat } {
  if (index === 0) return { kingdom: 'flora', habitat: 'land' };
  if (index === 1) {
    return { kingdom: 'fauna', habitat: biosphere.aquaticFraction >= 0.75 ? 'sea' : 'land' };
  }
  if (index === 2 && biosphere.kingdoms.includes('drifters')) {
    return { kingdom: 'drifters', habitat: 'air' };
  }
  const kingdom: KingdomId = index === 2 ? 'flora' : rng.pick(biosphere.kingdoms);
  const habitat: Habitat =
    index === 3
      ? biosphere.aquaticFraction >= 0.45
        ? 'sea'
        : 'wall'
      : pickHabitat(rng, biosphere.aquaticFraction, kingdom);
  return { kingdom, habitat };
}

/**
 * Derives lineage `index` strictly from `deriveSeed(biosphere.seed, 'lineage', index)` so
 * querying a single clade gives bit-for-bit identical results regardless of evaluation order.
 */
export function deriveLineage(biosphere: Biosphere, index: number): Lineage {
  if (!Number.isInteger(index) || index < 0 || index >= biosphere.lineageCount) {
    throw new RangeError(
      `deriveLineage: index must be an integer in [0, ${biosphere.lineageCount - 1}], got ${index}`,
    );
  }
  const wasm = tryDeriveLineagesWasm(biosphere, index + 1);
  if (wasm) return wasm[index] as Lineage;
  return deriveLineageScalar(biosphere, index);
}

/** Derives all `biosphere.lineageCount` lineages in batch, flagging whether WASM memory is warm. */
export function deriveAllLineages(biosphere: Biosphere): {
  lineages: Lineage[];
  inWasmMem: boolean;
} {
  const wasm = tryDeriveLineagesWasm(biosphere, biosphere.lineageCount);
  if (wasm) return { lineages: wasm, inWasmMem: true };
  const lineages: Lineage[] = new Array(biosphere.lineageCount);
  for (let i = 0; i < biosphere.lineageCount; i++) {
    lineages[i] = deriveLineageScalar(biosphere, i);
  }
  return { lineages, inWasmMem: false };
}

function deriveLineageScalar(biosphere: Biosphere, index: number): Lineage {
  const seed = deriveSeed(biosphere.seed, 'lineage', index);
  const rng = new Pcg32(seed);
  const nameSeed = rng.nextU32();
  const roots = rootCountFor(biosphere.lineageCount);

  if (index < roots) {
    const { kingdom, habitat } = rootDescriptor(biosphere, index, rng);
    const surfacePool =
      kingdom === 'flora'
        ? biosphere.strangeness < 0.45
          ? (['bark'] as const)
          : FLORA_SURFACES
        : kingdom === 'drifters'
          ? DRIFTER_SURFACES
          : FAUNA_SURFACES;
    const hueOffset =
      (index - (roots - 1) * 0.5) * lerp(0.55, 1.35, biosphere.strangeness) +
      rng.range(-0.22, 0.22);
    const colourSpread = lerp(0.05, 0.14, biosphere.strangeness);
    const anchorBase =
      kingdom === 'flora'
        ? rotateLinearHue(biosphere.primaryLeafRgb, hueOffset * 0.48)
        : rotateLinearHue(biosphere.secondaryLeafRgb, hueOffset + 0.9);
    const anchorAccent =
      kingdom === 'flora'
        ? rotateLinearHue(biosphere.secondaryLeafRgb, hueOffset * 0.48)
        : rotateLinearHue(biosphere.primaryLeafRgb, hueOffset + 1.45);

    const base: Lineage = {
      id: `l${index}`,
      index,
      parentIndex: null,
      depth: 0,
      seed,
      nameSeed,
      kingdom,
      habitat,
      surface: rng.pick(surfacePool),
      symmetry:
        kingdom === 'flora' ? (rng.nextFloat() < 0.65 ? 'radial' : 'spiral') : rng.pick(SYMMETRIES),
      baseColour: jitterRgb(anchorBase, rng, colourSpread),
      accentColour: jitterRgb(anchorAccent, rng, colourSpread),
      sizeRangeM: sizeRangeFor(kingdom, biosphere.heightScale, rng),
      limbCount: limbCountFor(kingdom, habitat, biosphere.strangeness, rng),
      gait: gaitFor(kingdom, habitat, rng),
    };
    return kingdom === 'flora' ? { ...base, floraPlan: baseFloraPlan(biosphere, rng) } : base;
  }

  // Pick an ancestor strictly before `index` respecting `biosphere.treeDepth`.
  const candidateIdx = Math.floor(rng.nextFloat() * index);
  const chosen = deriveLineageScalar(biosphere, candidateIdx);
  const parent =
    chosen.depth + 1 < biosphere.treeDepth
      ? chosen
      : deriveLineageScalar(biosphere, candidateIdx % roots);

  const habitatShift = rng.nextFloat() < 0.18 + biosphere.strangeness * 0.2;
  const habitat = habitatShift
    ? pickHabitat(rng, biosphere.aquaticFraction, parent.kingdom)
    : parent.habitat;
  const cladeHue = rng.range(-1, 1) * lerp(0.08, 0.22, biosphere.strangeness);
  const cladeSpread = lerp(0.02, 0.06, biosphere.strangeness);
  const sizeScale = rng.range(0.84, 1.18);
  const lo = clamp(parent.sizeRangeM[0] * sizeScale, parent.kingdom === 'flora' ? 0.8 : 0.1, 48);
  const hi = clamp(parent.sizeRangeM[1] * sizeScale, lo + 0.1, 90);
  const surfacePool =
    parent.kingdom === 'flora'
      ? FLORA_SURFACES
      : parent.kingdom === 'drifters'
        ? DRIFTER_SURFACES
        : FAUNA_SURFACES;
  const surface =
    rng.nextFloat() < biosphere.strangeness * 0.22 ? rng.pick(surfacePool) : parent.surface;
  const base: Lineage = {
    id: `l${index}`,
    index,
    parentIndex: parent.index,
    depth: parent.depth + 1,
    seed,
    nameSeed,
    kingdom: parent.kingdom,
    habitat,
    surface,
    symmetry: parent.symmetry,
    baseColour: jitterRgb(rotateLinearHue(parent.baseColour, cladeHue), rng, cladeSpread),
    accentColour: jitterRgb(rotateLinearHue(parent.accentColour, cladeHue), rng, cladeSpread),
    sizeRangeM: [lo, hi],
    limbCount: parent.limbCount,
    gait: habitat === parent.habitat ? parent.gait : gaitFor(parent.kingdom, habitat, rng),
  };
  return parent.floraPlan
    ? { ...base, floraPlan: mutateFloraPlan(parent.floraPlan, biosphere.strangeness, rng) }
    : base;
}

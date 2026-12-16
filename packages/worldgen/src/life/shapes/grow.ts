import type { PlantSpecies, TreeSpecies } from '@arcward/content';
import { TREE_VARIANTS, type TreeMesh } from '@arcward/core';
import { lerp } from '@arcward/detmath';
import { deriveSeed, Pcg32 } from '@arcward/rng';
import type { FloraGrammar } from '../tree-of-life/flora-grammar.ts';
import { growAlienCanopyMesh } from './alien-canopies.ts';
import { emitFoliageSites, mergeLeafSitesForLod1 } from './foliage.ts';
import { MeshBuilder, type TubeRing } from './geom.ts';
import { growDecurrentTree } from './grow-decurrent.ts';
import { growExcurrentTree } from './grow-excurrent.ts';
import { type BuildContext, type SkeletonBranch, sanitizePlantShape } from './grow-types.ts';
import { thinRingsForLod1WithSkirt } from './root-skirt.ts';

function thinRingsForLod1(rings: readonly TubeRing[]): TubeRing[] {
  return thinRingsForLod1WithSkirt(rings);
}

/**
 * Generate a deterministic multi-LOD tree mesh from species traits, species index, ring seed, and variant.
 */
export function growTree(
  species: PlantSpecies,
  speciesIndex: number,
  ringSeed: bigint,
  variant: number,
  grammar?: FloraGrammar,
): TreeMesh {
  if (!species || typeof species !== 'object') {
    throw new RangeError('growTree: species must be an object');
  }
  if (species.kind !== 'tree') {
    throw new Error(`growTree expected kind === 'tree', received ${species.kind} (${species.id})`);
  }
  if (typeof ringSeed !== 'bigint') {
    throw new RangeError(`growTree ringSeed must be a bigint, got ${typeof ringSeed}`);
  }
  if (!Number.isInteger(variant) || variant < 0 || variant >= TREE_VARIANTS) {
    throw new RangeError(`growTree variant must be 0..${TREE_VARIANTS - 1}, got ${variant}`);
  }
  if (!Number.isInteger(speciesIndex) || speciesIndex < 0) {
    throw new RangeError(`growTree speciesIndex must be >= 0, got ${speciesIndex}`);
  }
  if (!Array.isArray(species.heightM) || species.heightM.length < 2) {
    throw new RangeError('growTree heightM must be a [min, max] tuple');
  }

  const [minH, maxH] = species.heightM;
  if (!Number.isFinite(minH) || !Number.isFinite(maxH) || minH <= 0 || maxH <= 0 || maxH < minH) {
    throw new RangeError(
      `growTree heightM must be finite positive [min, max], got [${minH}, ${maxH}]`,
    );
  }

  const safeSpecies: TreeSpecies = {
    ...species,
    shape: sanitizePlantShape(species.shape),
  };
  const seed = deriveSeed(ringSeed, 'tree', speciesIndex, variant);
  if (grammar) return growAlienCanopyMesh(safeSpecies, grammar, variant, seed, speciesIndex);
  const rng = new Pcg32(seed);
  const targetHeightM = maxH > minH ? lerp(minH, maxH, 0.08 + 0.84 * rng.nextFloat()) : minH;

  const ctx: BuildContext = {
    species: safeSpecies,
    rng,
    targetHeightM,
    branches: [],
    leafSites: [],
    nextBranchId: 1,
  };

  const { crown, leaf } = safeSpecies.shape;
  const isExcurrent =
    crown === 'cone' || crown === 'column' || (crown === 'weeping' && leaf === 'needle');
  if (isExcurrent) {
    growExcurrentTree(ctx);
  } else {
    growDecurrentTree(ctx);
  }

  const builder = new MeshBuilder(4096, 16384);
  const minLeafY =
    crown === 'weeping' && leaf === 'frond' ? targetHeightM * 0.16 : targetHeightM * 0.05;

  // --- LOD 0: full branch hierarchy + detailed leaf clusters ---
  for (let i = 0; i < ctx.branches.length; i++) {
    const b = ctx.branches[i] as SkeletonBranch;
    builder.emitTube(b.rings, b.radialSidesLod0, b.closeTip);
  }
  emitFoliageSites(
    builder,
    leaf,
    ctx.leafSites,
    rng,
    { minY: minLeafY, maxY: Number.POSITIVE_INFINITY, maxR: Number.POSITIVE_INFINITY },
    false,
  );
  const lod0Count = builder.iCount;

  // LOD 0 is the tree: it alone sets heightM and radiusM. The larger merged LOD 1 clusters
  // are held just inside its bounding cylinder, so the outline does not grow at a distance.
  const lod0Bounds = builder.bounds();
  const lod1MaxY = lod0Bounds.maxY * (1 - 1e-6);
  const lod1MaxR = lod0Bounds.maxR * (1 - 1e-6);

  // --- LOD 1: drop last branch level & merge leaves into ~1/4 as many larger clusters ---
  const lod1FirstVertex = builder.vCount;
  const maxKeptLevel = Math.max(0, safeSpecies.shape.levels - 2);
  for (let i = 0; i < ctx.branches.length; i++) {
    const b = ctx.branches[i] as SkeletonBranch;
    if (b.level <= maxKeptLevel) {
      builder.emitTube(thinRingsForLod1(b.rings), b.radialSidesLod1, b.closeTip);
    }
  }
  builder.clampFrom(lod1FirstVertex, lod1MaxY, lod1MaxR);
  const batchSize = ctx.leafSites.length > 180 ? 5 : 4;
  const mergedSites = mergeLeafSitesForLod1(ctx.leafSites, batchSize, leaf);
  emitFoliageSites(
    builder,
    leaf,
    mergedSites,
    rng,
    { minY: minLeafY, maxY: lod1MaxY, maxR: lod1MaxR },
    true,
  );
  const lod1Count = builder.iCount - lod0Count;

  const { positions, normals, attrs, indices, heightM, radiusM } = builder.finalize(targetHeightM);

  return {
    species: speciesIndex,
    variant,
    positions,
    normals,
    attrs,
    indices,
    lods: [
      { first: 0, count: lod0Count },
      { first: lod0Count, count: lod1Count },
    ],
    heightM,
    radiusM,
  };
}

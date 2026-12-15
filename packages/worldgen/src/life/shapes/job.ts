import { plantSpecies } from '@arcward/content';
import type { GenJob, GenResult } from '@arcward/core';
import { seedFromName } from '@arcward/rng';
import type { RingContext } from '../../context/ring-context.ts';
import type { WorldgenJobHandler } from '../../worker.ts';
import { type Biosphere, generateBiosphere } from '../tree-of-life/biosphere.ts';
import { deriveFloraGrammar, type FloraGrammar } from '../tree-of-life/flora-grammar.ts';
import { deriveAllLineages } from '../tree-of-life/lineages.ts';
import { growTree } from './grow.ts';

type TreeMeshJob = Extract<GenJob, { kind: 'genTreeMesh' }>;
type TreeMeshResult = Extract<GenResult, { kind: 'treeMesh' }>;

const ALL_SPECIES = plantSpecies();
const REFERENCE_SEED = seedFromName('amber-hollow');
const ringFlora = new WeakMap<RingContext, { biosphere: Biosphere; grammars: FloraGrammar[] }>();

function treeGrammar(ctx: RingContext, species: number): FloraGrammar | undefined {
  // Preserve reference meshes even when the same seed is loaded under another display name.
  if (ctx.spec.seed === REFERENCE_SEED) return undefined;

  let flora = ringFlora.get(ctx);
  if (!flora) {
    const biosphere = generateBiosphere(ctx.spec);
    const grammars = deriveAllLineages(biosphere)
      .lineages.filter((lineage) => lineage.kingdom === 'flora')
      .map((lineage) => deriveFloraGrammar(biosphere, lineage, ctx.spec));
    flora = { biosphere, grammars };
    ringFlora.set(ctx, flora);
  }
  // Lineage zero is always land flora. Cycle the fixed content indices through the
  // native clades so variants share a grammar regardless of worker request order.
  return flora.grammars[species % flora.grammars.length];
}

/** Worldgen worker job handler for procedural multi-LOD tree meshes (`genTreeMesh`). */
export const jobHandler: WorldgenJobHandler<TreeMeshJob, TreeMeshResult> = {
  kind: 'genTreeMesh',
  handle(ctx, job) {
    const species = ALL_SPECIES[job.species];
    if (species?.kind !== 'tree') {
      throw new RangeError(
        `genTreeMesh: invalid tree species index ${job.species} (expected kind === 'tree')`,
      );
    }
    const grammar = treeGrammar(ctx, job.species);
    const data = growTree(species, job.species, ctx.spec.seed, job.variant, grammar);
    return {
      result: { kind: 'treeMesh', data },
      transfer: [
        data.positions.buffer,
        data.normals.buffer,
        data.attrs.buffer,
        data.indices.buffer,
      ],
    };
  },
};

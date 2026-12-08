import { plantSpecies } from '@arcward/content';
import type { WorldgenJobHandler } from '../../worker.ts';
import type { PlantJob, PlantJobResult } from './contract.ts';
import { growTree } from './grow.ts';

type TreeMeshJob = Extract<PlantJob, { kind: 'genTreeMesh' }>;
type TreeMeshResult = Extract<PlantJobResult, { kind: 'treeMesh' }>;

const ALL_SPECIES = plantSpecies();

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
    const data = growTree(species, job.species, ctx.spec.seed, job.variant);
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

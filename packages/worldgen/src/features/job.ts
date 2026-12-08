// Worker job handler for notable features (`genSectorFeatures`, design 20).
// Auto-discovered by `packages/worldgen/src/worker.ts` via `import.meta.glob('./**/job.ts')`.
import type { GenJob, GenResult } from '@arcward/core';
import type { RingContext } from '../context/ring-context.ts';
import type { WorldgenJobHandler } from '../worker.ts';
import type { GenSectorFeaturesJob, SectorFeaturesResult } from './contract.ts';
import { sectorFeatures } from './sector.ts';

const handler: WorldgenJobHandler<GenSectorFeaturesJob, SectorFeaturesResult> = {
  kind: 'genSectorFeatures',
  handle(ctx: RingContext, job: GenSectorFeaturesJob) {
    const data = sectorFeatures(ctx, job.i, job.j);
    return {
      result: { kind: 'sectorFeatures', data },
      transfer: [],
    };
  },
};

export const jobHandler = handler as unknown as WorldgenJobHandler<GenJob, GenResult>;
export default jobHandler;

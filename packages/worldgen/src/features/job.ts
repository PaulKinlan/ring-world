// Worker job handler for notable features (`genSectorFeatures`, design 20).
// Auto-discovered by `packages/worldgen/src/worker.ts` via `import.meta.glob('./**/job.ts')`.
import type { GenJob, GenResult } from '@arcward/core';
import type { RingContext } from '../context/ring-context.ts';
import type { WorldgenJobHandler } from '../worker.ts';
import { sectorFeatures } from './sector.ts';

type SectorFeaturesJob = Extract<GenJob, { kind: 'genSectorFeatures' }>;
type SectorFeaturesResult = Extract<GenResult, { kind: 'sectorFeatures' }>;

export const jobHandler: WorldgenJobHandler<SectorFeaturesJob, SectorFeaturesResult> = {
  kind: 'genSectorFeatures',
  handle(ctx: RingContext, job: SectorFeaturesJob) {
    const data = sectorFeatures(ctx, job.i, job.j);
    return {
      result: { kind: 'sectorFeatures', data },
      transfer: [],
    };
  },
};

export default jobHandler as unknown as WorldgenJobHandler<GenJob, GenResult>;

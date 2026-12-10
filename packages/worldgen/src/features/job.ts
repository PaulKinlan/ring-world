// Worker job handler for notable features (`genSectorFeatures`, design 20).
// Auto-discovered by `packages/worldgen/src/worker.ts` via `import.meta.glob('./**/job.ts')`.
import type { GenJob, GenResult } from '@arcward/core';
import type { RingContext } from '../context/ring-context.ts';
import type { WorldgenJobHandler } from '../worker.ts';
import { packSectorFeatures } from './pack.ts';
import { sectorFeatures } from './sector.ts';

type SectorFeaturesJob = Extract<GenJob, { kind: 'genSectorFeatures' }>;
type SectorFeaturesResult = Extract<GenResult, { kind: 'sectorFeatures' }>;

export type PackedSectorFeaturesResult = SectorFeaturesResult & {
  /** Zero-copy transferred binary buffer matching `packSectorFeatures(data)`. */
  readonly packed: ArrayBuffer;
};

export const jobHandler: WorldgenJobHandler<SectorFeaturesJob, SectorFeaturesResult> = {
  kind: 'genSectorFeatures',
  handle(ctx: RingContext, job: SectorFeaturesJob) {
    const data = sectorFeatures(ctx, job.i, job.j);
    const packed = packSectorFeatures(data);
    const result: PackedSectorFeaturesResult = { kind: 'sectorFeatures', data, packed };
    return {
      result,
      transfer: [packed],
    };
  },
};

export default jobHandler as unknown as WorldgenJobHandler<GenJob, GenResult>;

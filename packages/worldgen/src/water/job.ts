// Job handler for `genWaterNetwork`, auto-discovered by src/worker.ts via import.meta.glob('./**/job.ts').
import type { GenJob, GenResult } from '@arcward/core';
import type { JobOutput } from '@arcward/transport';
import type { RingContext } from '../context/ring-context.ts';
import { overviewSize } from '../overview/overview.ts';
import { packOverviewWater } from '../overview/overview-water-job.ts';
import type { WorldgenJobHandler } from '../worker.ts';
import { generateWaterNetworkForCarve, packedWaterNetwork } from './network/network.ts';

type WaterJob = Extract<GenJob, { kind: 'genWaterNetwork' }>;
type WaterResult = Extract<GenResult, { kind: 'waterNetwork' }>;

export const jobHandler: WorldgenJobHandler<WaterJob, WaterResult> = {
  kind: 'genWaterNetwork',
  handle(ctx: RingContext, job: WaterJob): JobOutput<WaterResult> {
    // Overview uses the carving subset (no feature extraction or lake polygons).
    // Full networks need a copy so transfer does not detach the cached bytes.
    const data =
      'overview' in job && job.overview === true
        ? packOverviewWater(
            ctx,
            generateWaterNetworkForCarve(ctx, job.provinceId),
            ...overviewSize(ctx.spec),
          )
        : packedWaterNetwork(ctx, job.provinceId).slice(0);
    return {
      result: {
        kind: 'waterNetwork',
        ringKey: job.ringKey,
        provinceId: job.provinceId,
        data,
        byteLength: data.byteLength,
      },
      transfer: [data],
    };
  },
};

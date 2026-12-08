// Job handler for `genWaterNetwork`, auto-discovered by src/worker.ts via import.meta.glob('./**/job.ts').
import type { GenJob, GenResult } from '@arcward/core';
import type { JobOutput } from '@arcward/transport';
import type { RingContext } from '../context/ring-context.ts';
import type { WorldgenJobHandler } from '../worker.ts';
import { packedWaterNetwork } from './network/network.ts';

type WaterJob = Extract<GenJob, { kind: 'genWaterNetwork' }>;
type WaterResult = Extract<GenResult, { kind: 'waterNetwork' }>;

export const jobHandler: WorldgenJobHandler<WaterJob, WaterResult> = {
  kind: 'genWaterNetwork',
  handle(ctx: RingContext, job: WaterJob): JobOutput<WaterResult> {
    // A copy, so transferring it does not detach the cached bytes.
    const data = packedWaterNetwork(ctx, job.provinceId).slice(0);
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

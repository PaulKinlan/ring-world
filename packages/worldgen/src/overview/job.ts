// Job handler for `genOverview`, auto-discovered by src/worker.ts via import.meta.glob('./**/job.ts').
import type { GenJob, GenResult } from '@arcward/core';
import type { JobOutput } from '@arcward/transport';
import type { RingContext } from '../context/ring-context.ts';
import '../generators/registry.ts';
import type { WorldgenJobHandler } from '../worker.ts';
import { generateOverview } from './overview.ts';

type OverviewJob = Extract<GenJob, { kind: 'genOverview' }>;
type OverviewResult = Extract<GenResult, { kind: 'overview' }>;

export const jobHandler: WorldgenJobHandler<OverviewJob, OverviewResult> = {
  kind: 'genOverview',
  handle(ctx: RingContext, job: OverviewJob): JobOutput<OverviewResult> {
    const data = generateOverview(ctx, job.width, job.height, job.rows);
    return {
      result: { kind: 'overview', data },
      transfer: [data.albedo.buffer, data.heights.buffer],
    };
  },
};

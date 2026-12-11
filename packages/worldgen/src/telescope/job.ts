// Job handler for `genTelescopePatch`, auto-discovered by src/worker.ts via
// import.meta.glob('./**/job.ts'). The job and result types are local until
// `@arcward/core` names them in `GenJob` / `GenResult` (a `contract` change of its own).
import type { JobOutput } from '@arcward/transport';
import type { RingContext } from '../context/ring-context.ts';
import type { WorldgenJobHandler } from '../worker.ts';
import { telescopePatch } from './patch.ts';
import type { TelescopePatchJob, TelescopePatchResult } from './types.ts';

export const jobHandler: WorldgenJobHandler<TelescopePatchJob, TelescopePatchResult> = {
  kind: 'genTelescopePatch',
  handle(ctx: RingContext, job: TelescopePatchJob): JobOutput<TelescopePatchResult> {
    const data = telescopePatch(ctx, job.centre, job.widthM, job.timeS);
    return {
      result: { kind: 'telescopePatch', data },
      transfer: [
        data.heights.buffer,
        data.cover.buffer,
        data.water.buffer,
        data.cloud.buffer,
        data.albedo.buffer,
      ],
    };
  },
};

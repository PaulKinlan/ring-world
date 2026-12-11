// Job handler for `genPlants`, auto-discovered by src/worker.ts via import.meta.glob('./**/job.ts').
import type { GenJob, GenResult } from '@arcward/core';
import type { JobOutput } from '@arcward/transport';
import type { RingContext } from '../../context/ring-context.ts';
import type { WorldgenJobHandler } from '../../worker.ts';
import { placePlants } from './place.ts';

type PlantsJob = Extract<GenJob, { kind: 'genPlants' }>;
type PlantsResult = Extract<GenResult, { kind: 'plants' }>;

export const jobHandler: WorldgenJobHandler<PlantsJob, PlantsResult> = {
  kind: 'genPlants',
  handle(ctx: RingContext, job: PlantsJob): JobOutput<PlantsResult> {
    const data = placePlants(ctx, job.key);
    return {
      result: { kind: 'plants', data },
      transfer: [data.instances.buffer],
    };
  },
};

// Job handler for `genPlants`, auto-discovered by src/worker.ts via import.meta.glob('./**/job.ts').
import type { GenJob, GenResult } from '@arcward/core';
import type { JobOutput } from '@arcward/transport';
import type { RingContext } from '../../context/ring-context.ts';
import type { WorldgenJobHandler } from '../../worker.ts';
import type { PlantJob, PlantJobResult } from './contract.ts';
import { placePlants } from './place.ts';

type PlantsJob = Extract<PlantJob, { kind: 'genPlants' }>;
type PlantsResult = Extract<PlantJobResult, { kind: 'plants' }>;

export const jobHandler = {
  kind: 'genPlants',
  handle(ctx: RingContext, job: PlantsJob): JobOutput<PlantsResult> {
    const data = placePlants(ctx, job.key);
    return {
      result: { kind: 'plants', data },
      transfer: [data.instances.buffer],
    };
  },
} as unknown as WorldgenJobHandler<GenJob, GenResult>;

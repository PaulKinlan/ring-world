// Job handler for `genGrovePlants` (task render-planted-groves-world, #5133, design 56),
// auto-discovered by src/worker.ts via import.meta.glob('./**/job.ts'). The wild plants of
// the tile with the planted groves the job carries laid over them, in the same `plants`
// result `genPlants` gives, so the render worker uploads it the same way.
import { capPlantings, type GenJob, type GenResult } from '@arcward/core';
import type { JobOutput } from '@arcward/transport';
import type { RingContext } from '../context/ring-context.ts';
import { placePlants } from '../life/placement/place.ts';
import type { WorldgenJobHandler } from '../worker.ts';
import { grovePlants, withGrovePlants } from './plants.ts';

type GrovePlantsJob = Extract<GenJob, { kind: 'genGrovePlants' }>;
type PlantsResult = Extract<GenResult, { kind: 'plants' }>;

export const jobHandler: WorldgenJobHandler<GrovePlantsJob, PlantsResult> = {
  kind: 'genGrovePlants',
  handle(ctx: RingContext, job: GrovePlantsJob): JobOutput<PlantsResult> {
    const wild = placePlants(ctx, job.key);
    const plantings = Array.isArray(job.plantings) ? capPlantings(job.plantings) : [];
    const data = withGrovePlants(wild, grovePlants(ctx, plantings, job.key, job.timeS));
    return {
      result: { kind: 'plants', data },
      transfer: [data.instances.buffer],
    };
  },
};

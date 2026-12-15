import type { GenJob, GenResult } from '@arcward/core';
import { type JobModule, registerJobHandlers, type WorldgenJobHandler } from './worker-registry.ts';

/** Discover every `./**\/job.ts` handler eagerly in `@arcward/worldgen` at any nesting depth. */
export function discoverJobHandlers(): Map<string, WorldgenJobHandler<GenJob, GenResult>> {
  return registerJobHandlers(import.meta.glob<JobModule>('./**/job.ts', { eager: true }));
}

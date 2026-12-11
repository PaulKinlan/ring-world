// Wraps the worldgen job client the trees pass uses (#5133, design 56): a `genPlants` job for a
// tile a planted grove can reach becomes `genGrovePlants`, carrying only those plantings and
// the time to grow them to. Every other job passes through untouched, so with no plantings
// the trees pass asks for exactly what it asked for before.
import type { GenJob, GenResult, RingKey } from '@arcward/core';
import type { TileJobClient } from '../terrain/stream.ts';
import type { GroveStore } from './store.ts';

export interface GroveJobClientOptions {
  readonly store: GroveStore;
  /** The current ring's circumference, metres; not positive while no ring is set. */
  readonly circumferenceM: () => number;
}

/** A `TileJobClient` that sends grove tiles to `genGrovePlants`. */
export function withGroveJobs(inner: TileJobClient, opts: GroveJobClientOptions): TileJobClient {
  const rewrite = (job: GenJob): GenJob => {
    if (job.kind !== 'genPlants') return job;
    const ringKey: RingKey = job.ringKey;
    const c = opts.circumferenceM();
    if (!(c > 0)) return job;
    const plantings = opts.store.plantingsForTile(ringKey, job.key, c);
    if (plantings.length === 0) return job;
    return {
      kind: 'genGrovePlants',
      ringKey,
      key: job.key,
      plantings,
      timeS: opts.store.timeS(ringKey),
    };
  };
  return {
    submit: (job: GenJob, priority: number): { id: number; result: Promise<GenResult> } =>
      inner.submit(rewrite(job), priority),
    reprioritise: (id: number, priority: number): void => inner.reprioritise(id, priority),
    cancel: (id: number): void => inner.cancel(id),
  };
}

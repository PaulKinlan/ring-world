// STAND-IN for startWorldgenWorker in @arcward/worldgen (task worldgen-terrain) until it
// merges. Joins the job pool and fails every job, so render's pool is wired but empty.
import type { GenJob, GenResult, MainToGen, WorkerScope } from '@arcward/core';
import { Channel, serveJobs } from '@arcward/transport';
import { asPort, startWorkerObs } from './worker-common.ts';

export function startWorldgenWorker(scope: WorkerScope): void {
  const main = new Channel<MainToGen, never>(asPort(scope));
  main.on('init', (m) => {
    startWorkerObs(scope, `gen${m.index}`, m.obs);
    serveJobs<GenJob, GenResult>(m.jobs, (job) => {
      throw new Error(`worldgen is not built yet (job ${job.kind})`);
    });
  });
}

// Static-import bench sim worker bootstrap loaded dynamically after detmath seeding (#4765).
import type { WorkerScope } from '@arcward/core';
import { type SimWorkerHandle, startSimWorker } from '@arcward/sim';

export function bootBenchSimWorker(scope: WorkerScope): SimWorkerHandle {
  return startSimWorker(scope);
}

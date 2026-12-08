import type { WorkerScope } from '@arcward/core';
import { startSimWorker } from '@arcward/sim';

startSimWorker(self as unknown as WorkerScope);

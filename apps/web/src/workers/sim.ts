import type { WorkerScope } from '@arcward/core';
import { startSimWorker } from '../stubs/sim.ts'; // becomes '@arcward/sim' when sim-core merges

startSimWorker(self as unknown as WorkerScope);

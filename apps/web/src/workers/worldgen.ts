import type { WorkerScope } from '@arcward/core';
import { startWorldgenWorker } from '../stubs/worldgen.ts'; // becomes '@arcward/worldgen' when worldgen-terrain merges

startWorldgenWorker(self as unknown as WorkerScope);

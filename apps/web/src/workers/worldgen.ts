import type { WorkerScope } from '@arcward/core';
import { startWorldgenWorker } from '@arcward/worldgen';

startWorldgenWorker(self as unknown as WorkerScope);

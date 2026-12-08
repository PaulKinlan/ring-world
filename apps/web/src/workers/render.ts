import type { WorkerScope } from '@arcward/core';
import { startRenderWorker } from '@arcward/render';

startRenderWorker(self as unknown as WorkerScope);

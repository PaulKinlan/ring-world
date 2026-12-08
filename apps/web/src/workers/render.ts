import type { WorkerScope } from '@arcward/core';
import { startRenderWorker } from '../stubs/render.ts'; // becomes '@arcward/render' when render-core merges

startRenderWorker(self as unknown as WorkerScope);

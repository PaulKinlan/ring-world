// The render worker as the page will start it, for worker.browser.test.ts.
import type { WorkerScope } from '@arcward/core';
import { startRenderWorker } from '../worker.ts';

startRenderWorker(self as unknown as WorkerScope);

import { absS, type WorkerScope } from '@arcward/core';
import { type RenderWorker, startRenderWorker } from '@arcward/render';
import { linkWorldgen } from '../integration/worldgen-link.ts';

let worker: RenderWorker | null = null;
worker = startRenderWorker(
  self as unknown as WorkerScope,
  linkWorldgen({ getFocusS: () => (worker?.renderer ? absS(worker.renderer.view) : 0) }),
);

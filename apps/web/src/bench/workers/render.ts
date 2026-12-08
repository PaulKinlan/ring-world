import type { WorkerScope } from '@arcward/core';
import { startRenderWorker } from '@arcward/render';
import { linkWorldgen } from '../../integration/worldgen-link.ts';

startRenderWorker(self as unknown as WorkerScope, linkWorldgen());

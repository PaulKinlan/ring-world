import type { WorkerScope } from '@arcward/core';
import { startRenderWorker } from '@arcward/render';
import { installDetmathSeedListener } from '../../integration/detmath-seed.ts';
import { linkWorldgen } from '../../integration/worldgen-link.ts';

installDetmathSeedListener();
startRenderWorker(self as unknown as WorkerScope, linkWorldgen());

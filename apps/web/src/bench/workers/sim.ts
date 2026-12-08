import type { WorkerScope } from '@arcward/core';
import { startSimWorker } from '@arcward/sim';
import { installDetmathSeedListener } from '../../integration/detmath-seed.ts';

installDetmathSeedListener();
startSimWorker(self as unknown as WorkerScope);

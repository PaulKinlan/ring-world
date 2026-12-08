import type { WorkerScope } from '@arcward/core';
import { startWorldgenWorker } from '@arcward/worldgen';
import { installDetmathSeedListener } from '../integration/detmath-seed.ts';

installDetmathSeedListener();
startWorldgenWorker(self as unknown as WorkerScope);

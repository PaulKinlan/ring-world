// Test-only worker entry: the same wiring apps/web will use.
import type { WorkerScope } from '@arcward/core';
import { startSimWorker } from '../worker.ts';

startSimWorker(self as unknown as WorkerScope);

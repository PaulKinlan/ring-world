// Test-only worker entry mirroring apps/web's worldgen worker wiring.
import type { WorkerScope } from '@arcward/core';
import { startWorldgenWorker } from '../worker.ts';

startWorldgenWorker(self as unknown as WorkerScope);

// Writes the stress snapshot as fast as it can.
import { SnapshotWriter } from '../index.ts';
import { writeStress } from './stress.ts';
import type { ToWriter } from './types.ts';

self.onmessage = (ev: MessageEvent<ToWriter>) => {
  const { buffer, port, durationMs, maxWrites } = ev.data;
  const w = new SnapshotWriter(buffer, { name: 'view', ports: port ? [port] : [] });
  postMessage({ started: true });
  const end = performance.now() + durationMs;
  let k = 1;
  while (k <= maxWrites && performance.now() < end) w.write(writeStress, k++);
  postMessage({ writes: k - 1 });
};

// Writes the stress snapshot as fast as it can.
import { beginWrite, endWrite, type SnapshotViews } from '@arcward/core';
import { SnapshotWriter } from '../index.ts';
import { STRESS_COUNT, STRESS_FIRST, STRESS_SUM, type ToWriter } from './types.ts';

function writeStress(v: SnapshotViews, k: number): void {
  beginWrite(v);
  let sum = 0;
  for (let i = 0; i < STRESS_COUNT; i++) {
    const x = (k * 2654435761 + i) >>> 0;
    v.u32[STRESS_FIRST + i] = x;
    sum = (sum + x) >>> 0;
  }
  v.u32[STRESS_SUM] = sum;
  endWrite(v);
}

self.onmessage = (ev: MessageEvent<ToWriter>) => {
  const { buffer, port, durationMs, maxWrites } = ev.data;
  const w = new SnapshotWriter(buffer, { name: 'view', ports: port ? [port] : [] });
  postMessage({ started: true });
  const end = performance.now() + durationMs;
  let k = 1;
  while (k <= maxWrites && performance.now() < end) w.write(writeStress, k++);
  postMessage({ writes: k - 1 });
};

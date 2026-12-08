import { serveJobs } from '../index.ts';
import type { SpinJob, SpinResult } from './types.ts';

let ring: string | null = null;
// Gates let a test hold a job open without depending on timing: see SpinJob.gate.
const released = new Set<string>();
const waiting = new Map<string, () => void>();
const gateOpen = (gate: string): Promise<void> =>
  released.has(gate) ? Promise.resolve() : new Promise((r) => waiting.set(gate, r));

self.onmessage = (ev: MessageEvent<{ port: MessagePort }>) => {
  serveJobs<SpinJob, SpinResult>(
    ev.data.port,
    async (job) => {
      if (job.gate) await gateOpen(job.gate);
      if (job.spinMs) {
        const end = performance.now() + job.spinMs;
        while (performance.now() < end) {}
      }
      if (job.n < 0) throw new Error(`bad job ${job.n}`);
      if (job.bytes) {
        const buffer = new ArrayBuffer(job.bytes);
        return { result: { n: job.n, doubled: job.n * 2, ring, buffer }, transfer: [buffer] };
      }
      return { result: { n: job.n, doubled: job.n * 2, ring }, transfer: [] };
    },
    {
      onMessage(m) {
        const msg = m as { type?: string; ring?: string; gate?: string };
        if (msg.type === 'setRing') ring = msg.ring ?? null;
        else if (msg.type === 'release' && msg.gate) {
          released.add(msg.gate);
          waiting.get(msg.gate)?.();
          waiting.delete(msg.gate);
        }
      },
    },
  );
};

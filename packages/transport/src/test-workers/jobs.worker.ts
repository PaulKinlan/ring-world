import { serveJobs } from '../index.ts';
import type { SpinJob, SpinResult } from './types.ts';

let ring: string | null = null;

self.onmessage = (ev: MessageEvent<{ port: MessagePort }>) => {
  serveJobs<SpinJob, SpinResult>(
    ev.data.port,
    (job) => {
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
        const msg = m as { type?: string; ring?: string };
        if (msg.type === 'setRing') ring = msg.ring ?? null;
      },
    },
  );
};

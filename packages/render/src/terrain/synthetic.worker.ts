// Synthetic worldgen worker for the terrain workbench and GPU check. Speaks the exact
// @arcward/transport serveJobs<GenJob, GenResult> + setRing broadcast protocol.
import {
  type GenJob,
  type GenResult,
  isMessage,
  type MainToGen,
  type RingSpec,
  type WorkerScope,
} from '@arcward/core';
import { serveJobs } from '@arcward/transport';
import { debugRing } from '../debug/ring.ts';
import { generateSyntheticTile } from './synthetic.ts';

const scope = self as unknown as WorkerScope;
let ring: RingSpec = debugRing();

scope.addEventListener('message', (ev: MessageEvent) => {
  const m = ev.data as unknown;
  if (!isMessage(m)) return;
  if (m.type === 'init') {
    const init = m as MainToGen;
    serveJobs<GenJob, GenResult>(
      init.jobs,
      (job) => {
        if (job.kind !== 'genTile') {
          throw new Error(`synthetic terrain worker does not serve ${job.kind}`);
        }
        const data = generateSyntheticTile(ring, job.ringKey, job.key);
        return {
          result: { kind: 'tile', data },
          transfer: [data.heights.buffer, data.material.buffer],
        };
      },
      {
        onMessage(msg) {
          if (isMessage(msg) && msg.type === 'setRing') {
            ring = msg.spec;
          }
        },
      },
    );
  }
});

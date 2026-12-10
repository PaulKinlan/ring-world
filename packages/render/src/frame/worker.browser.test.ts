// The render worker end to end: init with an OffscreenCanvas and ports, ready, first
// frame, and GPU and CPU histograms arriving on the obs port.
import {
  type ObsPortMessage,
  type ObsRecord,
  PROTOCOL_VERSION,
  type RenderToMain,
  VIEW_SNAPSHOT_BYTES,
} from '@arcward/core';
import { createSnapshotBuffer } from '@arcward/transport';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { tierForAdapter } from '../testing/software-adapter.ts';
import { canPresent, FakeView } from './testing.ts';

// Under concurrent 2-core SwiftShader CI (`pnpm check`), WebGPU worker cold-start and 5 s
// histogram flushes can exceed tight 10 s / 30 s bounds (#614). Keep every assertion intact
// and exit early on `fatal`.
const FIRST_FRAME_TIMEOUT_MS = 45_000;
const HIST_TIMEOUT_MS = 25_000;
const GPU_HIST_TIMEOUT_MS = 15_000;
const TEST_TIMEOUT_MS = 90_000;

describe('render worker', () => {
  it(
    'starts, draws, and reports render and GPU histograms',
    async (t) => {
      if (!(await canPresent())) {
        console.warn('skipped: this browser cannot present WebGPU frames to a canvas');
        return t.skip();
      }
      const adapter = (await navigator.gpu?.requestAdapter()) ?? null;
      const tier = tierForAdapter(adapter, {
        software: { width: 96, height: 54 },
        hardware: { laptop: { width: 160, height: 90 } },
      });
      const worker = new Worker(new URL('./render.test-worker.ts', import.meta.url), {
        type: 'module',
      });
      const obsChannel = new MessageChannel();
      const snapChannel = new MessageChannel();
      try {
        const fromWorker: RenderToMain[] = [];
        worker.addEventListener('message', (e) => fromWorker.push(e.data as RenderToMain));
        const records: ObsRecord[] = [];
        obsChannel.port1.onmessage = (e) => records.push(...(e.data as ObsPortMessage).records);
        const { buffer, shared } = createSnapshotBuffer(VIEW_SNAPSHOT_BYTES);
        expect(shared).toBe(true); // the test page is cross-origin isolated
        const view = new FakeView(buffer);
        view.set({ ts0: 10, s: 0, h: 5, pitch: -0.3 }, true);
        const canvas = document.createElement('canvas');
        const offscreen = canvas.transferControlToOffscreen();
        worker.postMessage(
          {
            v: PROTOCOL_VERSION,
            type: 'init',
            canvas: offscreen,
            quality: 'low',
            flags: ['debug-grid'],
            dpr: 1,
            snapshots: { input: null, view: buffer as SharedArrayBuffer },
            worldgen: [],
            snapshotPort: snapChannel.port2,
            obs: obsChannel.port2,
          },
          [offscreen, snapChannel.port2, obsChannel.port2],
        );
        worker.postMessage({
          v: PROTOCOL_VERSION,
          type: 'resize',
          width: tier.width,
          height: tier.height,
          dpr: 1,
        });
        worker.postMessage({ v: PROTOCOL_VERSION, type: 'setRing', spec: debugRing() });
        const until = async (cond: () => boolean, ms: number) => {
          const end = Date.now() + ms;
          while (!cond() && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
        };
        await until(
          () => fromWorker.some((m) => m.type === 'firstFrame' || m.type === 'fatal'),
          FIRST_FRAME_TIMEOUT_MS,
        );
        expect(fromWorker.find((m) => m.type === 'fatal')).toBeUndefined();
        const ready = fromWorker.find((m) => m.type === 'ready');
        expect(ready).toBeDefined();
        if (ready?.type === 'ready')
          console.log('adapter', ready.adapter.description, ready.features.join(','));
        expect(fromWorker.some((m) => m.type === 'firstFrame')).toBe(true);
        // Histograms are summarised every 5 s.
        const hist = (n: string) =>
          records.some((r) => r.k === 'hist' && r.n === n && r.th === 'render');
        await until(() => hist('render.frame') && hist('render.encode'), HIST_TIMEOUT_MS);
        expect(hist('render.frame')).toBe(true);
        if (ready?.type === 'ready' && ready.features.includes('timestamp-query')) {
          await until(() => hist('gpu.debug') && hist('gpu.tonemap'), GPU_HIST_TIMEOUT_MS);
          expect(hist('gpu.debug')).toBe(true);
        }
        expect(records.some((r) => r.k === 'event' && r.n === 'gpu')).toBe(true);
        expect(records.filter((r) => r.k === 'error')).toEqual([]);
      } finally {
        worker.terminate();
        obsChannel.port1.close();
        snapChannel.port1.close();
      }
    },
    TEST_TIMEOUT_MS,
  );
});

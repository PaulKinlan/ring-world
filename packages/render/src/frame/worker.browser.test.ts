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
import { canPresent, FakeView } from './testing.ts';

describe('render worker', () => {
  it('starts, draws, and reports render and GPU histograms', async (t) => {
    if (!(await canPresent())) {
      console.warn('skipped: this browser cannot present WebGPU frames to a canvas');
      return t.skip();
    }
    const worker = new Worker(new URL('./render.test-worker.ts', import.meta.url), {
      type: 'module',
    });
    const fromWorker: RenderToMain[] = [];
    worker.addEventListener('message', (e) => fromWorker.push(e.data as RenderToMain));
    const obsChannel = new MessageChannel();
    const records: ObsRecord[] = [];
    obsChannel.port1.onmessage = (e) => records.push(...(e.data as ObsPortMessage).records);
    const snapChannel = new MessageChannel();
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
    worker.postMessage({ v: PROTOCOL_VERSION, type: 'resize', width: 160, height: 90, dpr: 1 });
    worker.postMessage({ v: PROTOCOL_VERSION, type: 'setRing', spec: debugRing() });
    const until = async (cond: () => boolean, ms: number) => {
      const end = performance.now() + ms;
      while (!cond() && performance.now() < end) await new Promise((r) => setTimeout(r, 20));
    };
    await until(() => fromWorker.some((m) => m.type === 'firstFrame'), 10000);
    expect(fromWorker.find((m) => m.type === 'fatal')).toBeUndefined();
    const ready = fromWorker.find((m) => m.type === 'ready');
    expect(ready).toBeDefined();
    if (ready?.type === 'ready')
      console.log('adapter', ready.adapter.description, ready.features.join(','));
    expect(fromWorker.some((m) => m.type === 'firstFrame')).toBe(true);
    // Histograms are summarised every 5 s.
    const hist = (n: string) =>
      records.some((r) => r.k === 'hist' && r.n === n && r.th === 'render');
    await until(() => hist('render.frame') && hist('render.encode'), 12000);
    expect(hist('render.frame')).toBe(true);
    if (ready?.type === 'ready' && ready.features.includes('timestamp-query')) {
      await until(() => hist('gpu.debug') && hist('gpu.tonemap'), 6000);
      expect(hist('gpu.debug')).toBe(true);
    }
    expect(records.some((r) => r.k === 'event' && r.n === 'gpu')).toBe(true);
    expect(records.filter((r) => r.k === 'error')).toEqual([]);
    worker.terminate();
  }, 30000);
});

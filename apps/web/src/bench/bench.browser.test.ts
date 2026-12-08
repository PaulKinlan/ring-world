import { afterEach, describe, expect, it } from 'vitest';
import { type App, defaultWorkers, startApp, type WorkerFactory } from '../app.ts';
import { attachBench, type BenchWindowApi } from './index.ts';

let app: App | undefined;
afterEach(() => {
  app?.stop();
  app = undefined;
  delete (globalThis as { __arcwardBench?: BenchWindowApi }).__arcwardBench;
  document.body.replaceChildren();
});

/** Lightweight render worker that speaks the real protocol without taking a SwiftShader GPU slot. */
function makeLightRenderWorker(): Worker {
  const code = `
    self.onmessage = (ev) => {
      const m = ev.data;
      if (!m || m.v !== 1) return;
      if (m.type === 'init') {
        self.postMessage({
          v: 1,
          type: 'ready',
          adapter: { vendor: 'test', architecture: 'mock', description: 'Bench Test GPU' },
          features: ['timestamp-query'],
        });
        setTimeout(() => {
          self.postMessage({ v: 1, type: 'firstFrame', ms: 12 });
        }, 10);
      }
    };
  `;
  const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
  const worker = new Worker(url, { name: 'render' });
  URL.revokeObjectURL(url);
  return worker;
}

describe('browser bench harness', () => {
  it('drives the real sim worker along followPath and collects obs metrics', async () => {
    const canvas = document.createElement('canvas');
    canvas.style.cssText = 'width: 320px; height: 200px';
    const message = document.createElement('div');
    message.hidden = true;
    document.body.append(canvas, message);

    const renderMsgs: Array<{ type: string; quality?: string; dpr?: number }> = [];
    const workers: WorkerFactory = (kind, index) => {
      if (kind === 'sim') {
        return new Worker(new URL('./workers/sim.ts', import.meta.url), {
          type: 'module',
          name: 'sim',
        });
      }
      if (kind === 'render') {
        const w = makeLightRenderWorker();
        const post = w.postMessage.bind(w) as (m: unknown, t?: Transferable[]) => void;
        w.postMessage = ((m: unknown, t?: Transferable[]) => {
          renderMsgs.push(m as { type: string; quality?: string; dpr?: number });
          post(m, t);
        }) as Worker['postMessage'];
        return w;
      }
      return defaultWorkers(kind, index);
    };

    app = startApp({
      canvas,
      message,
      location: { pathname: '/r/amber-hollow', search: '?class=great&t=0.5', hash: '' },
      history: { state: null, replaceState: () => {} },
      workers,
      genWorkers: 1,
      dpr: 3,
      telemetry: false,
      dev: false,
      reload: null,
    });

    const handle = attachBench(app, '?bench=great-noon-walk&benchDuration=0.4&quality=low', {
      settleMs: 1200,
    });
    expect(handle).not.toBeNull();
    const result = await handle?.promise;

    expect(result?.scene).toBe('great-noon-walk');
    expect(result?.quality).toBe('low');
    expect(app.quality).toBe('low');
    const lastResize = [...renderMsgs].reverse().find((m) => m.type === 'resize');
    expect(lastResize?.dpr).toBe(1.5);
    expect(result?.durationS).toBe(0.4);
    expect(result?.firstFrameMs).not.toBeNull();
    expect(result?.adapter.description).toBe('Bench Test GPU');
    expect(result?.timestamps).toBe(true);
    expect(
      result?.threads['sim.tick']?.count ?? result?.threads['sim.tickMs']?.count ?? 0,
    ).toBeGreaterThan(0);
    const api = (globalThis as { __arcwardBench?: BenchWindowApi }).__arcwardBench;
    expect(api?.status).toBe('done');
  });
});

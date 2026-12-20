import { FRAME_INTERVAL_METRIC } from '@arcward/core';
import { obs } from '@arcward/obs';
import { afterEach, describe, expect, it } from 'vitest';
import { type App, defaultWorkers, startApp, type WorkerFactory } from '../../app.ts';
import { attachPhoneProbe, type PhoneProbe } from './run.ts';
import { createPhoneView } from './view.ts';

let app: App | undefined;
let probe: PhoneProbe | undefined;
afterEach(() => {
  probe?.stop();
  app?.stop();
  app = probe = undefined;
  document.body.replaceChildren();
});

/** A render worker that speaks the protocol without a GPU (as in bench.browser.test.ts). */
function stubRenderWorker(): Worker {
  const code = `
    self.onmessage = (ev) => {
      const m = ev.data;
      if (!m || m.v !== 1 || m.type !== 'init') return;
      self.postMessage({ v: 1, type: 'ready',
        adapter: { vendor: 'test', architecture: 'stub', description: 'Phone Test GPU' },
        features: ['texture-compression-astc'] });
      setTimeout(() => self.postMessage({ v: 1, type: 'firstFrame', ms: 9 }), 10);
    };
  `;
  const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
  const w = new Worker(url, { name: 'render' });
  URL.revokeObjectURL(url);
  return w;
}

describe('phone report page', () => {
  it('runs the path, renders the report and sends it as bench.phone', async () => {
    const canvas = document.createElement('canvas');
    canvas.style.cssText = 'width: 390px; height: 200px';
    const message = document.createElement('div');
    message.hidden = true;
    document.body.append(canvas, message);

    const workers: WorkerFactory = (kind, index) => {
      if (kind === 'render') return stubRenderWorker();
      if (kind === 'sim') {
        return new Worker(new URL('../workers/sim.ts', import.meta.url), {
          type: 'module',
          name: 'sim',
        });
      }
      return defaultWorkers(kind, index);
    };
    app = startApp({
      canvas,
      message,
      location: { pathname: '/r/amber-hollow', search: '?class=small&t=0.5', hash: '' },
      history: { state: null, replaceState: () => {} },
      workers,
      genWorkers: 1,
      dpr: 3,
      telemetry: false,
      dev: false,
      reload: null,
    });
    probe = attachPhoneProbe(app, canvas);

    const sent: Array<Record<string, unknown>> = [];
    app.hub.addSink({
      name: 'spy',
      write(records) {
        for (const r of records) if (r.k === 'event' && r.n === 'bench.phone') sent.push(r.d ?? {});
      },
    });

    // The stub draws nothing, so stand in for the render worker's frame interval meter.
    const feed = setInterval(() => {
      const h = obs.hist(FRAME_INTERVAL_METRIC);
      for (let i = 0; i < 10; i++) h.add(16.7);
      h.add(40);
    }, 50);
    const report = await probe
      .run({
        address: '/r/amber-hollow?class=small&t=0.5',
        durationS: 0.5,
        grants: { fullscreen: 'denied', wakeLock: 'granted', orientationLock: 'unsupported' },
        bench: { settleMs: 300 },
        run: 'test42',
      })
      .finally(() => clearInterval(feed));

    expect(report.run).toBe('test42');
    expect(report.scene).toBe('phone-walk');
    expect(report.frames).toBeGreaterThan(0);
    // The obs histogram is bucketed: the median comes back within a bucket of 16.7 ms.
    expect(report.p50).toBeGreaterThan(15);
    expect(report.p50).toBeLessThan(19);
    expect(report.worst).toBeGreaterThanOrEqual(40);
    expect(report.over20).toBeGreaterThan(0);
    expect(report.adapter.description).toBe('Phone Test GPU');
    expect(report.features).toEqual(['texture-compression-astc']);
    expect(report.timestamps).toBe(false);
    expect(report.canvas.cssWidth).toBe(390);
    expect(report.canvas.dpr).toBe(Math.min(devicePixelRatio, 2));
    expect(report.canvas.width).toBe(Math.round(390 * report.canvas.dpr));
    expect(report.wakeLock).toBe('granted');
    expect(sent).toHaveLength(1);
    expect(sent[0]?.run).toBe('test42');
    expect(sent[0]?.adapter).toEqual({ vendor: 'unknown', architecture: 'unknown' });

    const copied: string[] = [];
    const downloaded: Array<{ filename: string; text: string }> = [];
    const view = createPhoneView(document.body, {
      copyText: async (text) => {
        copied.push(text);
      },
      downloadFile: (filename, text) => {
        downloaded.push({ filename, text });
      },
    });
    view.showReport(report, false, () => {});
    expect(view.root.querySelector('[data-phone="sent"]')?.textContent).toMatch(/Not sent/);
    expect(view.root.querySelector('[data-phone="run"]')?.textContent).toBe('test42');
    expect(view.root.querySelector('[data-phone="fps"]')?.textContent).toMatch(/fps/);
    expect(view.root.querySelector('[data-phone="upload-status"]')?.textContent).toBe(
      'Local only (telemetry off)',
    );
    expect(view.root.textContent).toMatch(/no timestamp queries/);

    const copyBtn = view.root.querySelector<HTMLButtonElement>('[data-phone="copy-run"]');
    expect(copyBtn?.textContent).toBe('Copy run id');
    copyBtn?.click();
    await Promise.resolve();
    expect(copied).toEqual(['test42']);
    expect(copyBtn?.textContent).toBe('Copied');

    const copyJsonBtn = view.root.querySelector<HTMLButtonElement>('[data-phone="copy-json"]');
    copyJsonBtn?.click();
    await Promise.resolve();
    expect(JSON.parse(copied[1] ?? '{}').sceneId).toBe('phone-walk');
    expect(copyJsonBtn?.textContent).toBe('Copied JSON');

    const dlBtn = view.root.querySelector<HTMLButtonElement>('[data-phone="download-json"]');
    dlBtn?.click();
    expect(downloaded).toHaveLength(1);
    expect(downloaded[0]?.filename).toBe('arcward-phone-test42.json');
    expect(JSON.parse(downloaded[0]?.text ?? '{}').run).toBe('test42');

    view.setUploadStatus('Uploaded to /_/perf-run');
    expect(view.root.querySelector('[data-phone="upload-status"]')?.textContent).toBe(
      'Uploaded to /_/perf-run',
    );

    // Clipboard failure shows clear feedback and selects the run id text for manual copying.
    const failingView = createPhoneView(document.body, {
      copyText: async () => {
        throw new Error('denied');
      },
    });
    failingView.showReport(report, true, () => {});
    const failBtn = failingView.root.querySelector<HTMLButtonElement>('[data-phone="copy-run"]');
    failBtn?.click();
    await new Promise((r) => setTimeout(r, 0));
    expect(failBtn?.textContent).toBe('Copy failed');
    expect(window.getSelection()?.toString()).toBe('test42');
  });

  it('shows a start button reflecting durationS that starts the run once', () => {
    const view = createPhoneView(document.body);
    let n = 0;
    view.showStart(12, () => n++);
    const b = view.root.querySelector<HTMLButtonElement>('[data-phone="start"]');
    expect(b?.textContent).toBe('Start the 12 second run');
    expect(view.root.textContent).toContain('for 12 seconds');
    b?.click();
    b?.click();
    expect(n).toBe(1);

    view.showStart(1, () => {});
    expect(view.root.querySelector('[data-phone="start"]')?.textContent).toBe(
      'Start the 1 second run',
    );
    expect(view.root.textContent).toContain('for 1 second,');

    view.showStart(0.04, () => {});
    expect(view.root.querySelector('[data-phone="start"]')?.textContent).toBe(
      'Start the 0.04 second run',
    );
    expect(view.root.textContent).toContain('for 0.04 seconds,');
  });
});

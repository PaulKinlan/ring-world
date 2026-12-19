import { expect, it } from 'vitest';
import { createTrustedModuleWorker } from '../skeleton/trusted-types.ts';
import renderUrl from '../workers/render.ts?worker&url';
import { browserHint } from './page.ts';

it('reports only browser major and platform hints', () => {
  expect(browserHint('Android 14; PRIVATE Chrome/130.1.2 SamsungBrowser/25.0')).toBe(
    'Android SamsungBrowser/25',
  );
  expect(browserHint('Android 12; PRIVATE; wv) Chrome/123.4')).toBe('Android WebView Chrome/123');
});

it('starts the diagnostic render entry and finishes without a game init or obs port', async () => {
  const worker = createTrustedModuleWorker(renderUrl, 'gpu-trace');
  try {
    const canvas = document.createElement('canvas').transferControlToOffscreen();
    const lines: string[] = [];
    await new Promise<void>((resolve, reject) => {
      worker.onerror = reject;
      worker.onmessage = ({ data }) => {
        if (data === null) resolve();
        else if (data === 'worker: probe failed') reject(new Error(data));
        else lines.push(data);
      };
      worker.postMessage(canvas, [canvas]);
    });
    expect(lines[0]).toBe('worker: started');
    expect(
      lines.some((line) =>
        /^(worker.gpu: absent|adapter: (null|rejected)|configure: ok)/.test(line),
      ),
    ).toBe(true);
    if (lines.includes('worker.gpu: present')) {
      for (const label of ['default', 'low-power', 'forceFallbackAdapter=true']) {
        expect(
          lines.some((line) => line.startsWith(`${label}: `) && /: (ok|null|rejected)/.test(line)),
        ).toBe(true);
      }
    }
  } finally {
    worker.terminate();
  }
}, 30000);

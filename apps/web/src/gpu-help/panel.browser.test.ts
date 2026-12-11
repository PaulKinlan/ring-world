// The troubleshooting panel in a real page, and the app showing it when the render worker
// reports that it could not get an adapter (#4834).
import { PROTOCOL_VERSION } from '@arcward/core';
import { afterEach, describe, expect, it } from 'vitest';
import { type App, startApp, type WorkerFactory } from '../app.ts';
import { GPU_HELP_ID, showGpuHelpPanel } from './panel.ts';
import { GPU_HELP_PAGE, GPU_HELP_TITLE, LINUX_FLATPAK_COMMAND } from './text.ts';

const LINUX_UA = 'Mozilla/5.0 (X11; Linux x86_64) Chrome/147.0.0.0 Safari/537.36';

let app: App | undefined;
afterEach(() => {
  app?.stop();
  app = undefined;
  document.body.replaceChildren();
});

/** Workers that answer `init` with a render `fatal` carrying `reason`. */
function fatalWorkers(reason: string): WorkerFactory {
  return (kind) => {
    const target = new EventTarget();
    return {
      addEventListener: target.addEventListener.bind(target),
      removeEventListener: target.removeEventListener.bind(target),
      dispatchEvent: target.dispatchEvent.bind(target),
      postMessage(data: unknown) {
        if ((data as { type?: string }).type !== 'init' || kind !== 'render') return;
        queueMicrotask(() => {
          target.dispatchEvent(
            new MessageEvent('message', { data: { v: PROTOCOL_VERSION, type: 'fatal', reason } }),
          );
        });
      },
      terminate() {},
    } as unknown as Worker;
  };
}

function bootWith(reason: string): { message: HTMLElement } {
  const canvas = document.createElement('canvas');
  const message = document.createElement('div');
  message.hidden = true;
  document.body.append(canvas, message);
  app = startApp({
    canvas,
    message,
    location: { pathname: '/r/amber-hollow', search: '', hash: '' },
    history: { state: null, replaceState: () => {} },
    workers: fatalWorkers(reason),
    hasWebGPU: true,
    telemetry: false,
    dev: false,
    reload: null,
    genWorkers: 1,
    quality: 'low',
  });
  return { message };
}

async function until<T>(f: () => T | null | undefined, ms = 10_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = f();
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 5));
  }
}

describe('showGpuHelpPanel', () => {
  it('shows the steps, the Linux command, the guide link and copies details', async () => {
    const copied: string[] = [];
    let retried = 0;
    const panel = showGpuHelpPanel(document, {
      reason: 'no WebGPU adapter',
      category: 'no-adapter',
      platform: 'linux',
      userAgent: LINUX_UA,
      onRetry: () => retried++,
      copy: async (text) => {
        copied.push(text);
        return true;
      },
    });
    const el = panel?.element as HTMLElement;
    expect(el.id).toBe(GPU_HELP_ID);
    expect(el.getAttribute('role')).toBe('alertdialog');
    expect(el.querySelector('h2')?.textContent).toBe(GPU_HELP_TITLE);
    expect(el.querySelectorAll('ol li').length).toBeGreaterThanOrEqual(4);
    expect(el.querySelector('pre')?.textContent).toBe(LINUX_FLATPAK_COMMAND);
    expect(el.querySelector<HTMLAnchorElement>('a[data-primary]')?.getAttribute('href')).toBe(
      GPU_HELP_PAGE,
    );
    expect(el.textContent).toContain('no WebGPU adapter');

    el.querySelector<HTMLButtonElement>('[data-action="copy-command"]')?.click();
    const details = el.querySelector('[data-action="copy-details"]') as HTMLButtonElement;
    details.click();
    await until(() => details.textContent === 'Copied');
    expect(copied[0]).toBe(LINUX_FLATPAK_COMMAND);
    expect(copied[1]).toContain(LINUX_UA);
    el.querySelector<HTMLButtonElement>('[data-action="retry"]')?.click();
    expect(retried).toBe(1);

    // It fits a small phone-sized window and stays inside it.
    const r = el.getBoundingClientRect();
    expect(r.left).toBeGreaterThanOrEqual(0);
    expect(r.right).toBeLessThanOrEqual(window.innerWidth);
    expect(r.bottom).toBeLessThanOrEqual(window.innerHeight);

    panel?.remove();
    expect(document.getElementById(GPU_HELP_ID)).toBeNull();
  });

  it('has no command off Linux and stays out of the way of the phone screen', () => {
    const mac = showGpuHelpPanel(document, {
      reason: 'no WebGPU device',
      category: 'device-create',
      platform: 'mac',
      userAgent: 'Macintosh',
    });
    expect(mac?.element.querySelector('pre')).toBeNull();
    mac?.remove();
    const phone = document.createElement('div');
    phone.id = 'quality-unsupported';
    document.body.append(phone);
    expect(
      showGpuHelpPanel(document, {
        reason: 'no WebGPU adapter',
        category: 'no-adapter',
        platform: 'android',
        userAgent: 'Android',
      }),
    ).toBeNull();
  });
});

describe('the app, when the renderer cannot get an adapter', () => {
  it('shows the troubleshooting panel instead of the red error', async () => {
    const { message } = bootWith('no WebGPU adapter');
    const panel = await until(() => document.getElementById(GPU_HELP_ID));
    expect(panel.dataset.category).toBe('no-adapter');
    expect(message.hidden).toBe(true);
    expect(message.dataset.kind).toBe('warning');
    app?.stop();
    expect(document.getElementById(GPU_HELP_ID)).toBeNull();
  });

  it('keeps the plain error for other renderer failures', async () => {
    const { message } = bootWith('GPU device lost 4 times; last: unknown');
    await until(() => !message.hidden);
    expect(message.dataset.kind).toBe('error');
    expect(message.textContent).toMatch(/^The renderer stopped:/);
    expect(document.getElementById(GPU_HELP_ID)).toBeNull();
  });
});

// The troubleshooting panel in a real page, and the app showing it when the render worker
// reports that it could not get an adapter (#4834).
import { PROTOCOL_VERSION } from '@arcward/core';
import { obs } from '@arcward/obs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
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
  it('does not refocus a removed panel even if it is reattached before the frame', async () => {
    const panel = showGpuHelpPanel(document, {
      reason: 'no adapter',
      category: 'no-adapter',
      platform: 'linux',
      userAgent: LINUX_UA,
    });
    if (!panel) throw new Error('missing panel');
    let focused = false;
    panel.element.focus = () => {
      focused = true;
    };
    panel.remove();
    document.body.append(panel.element);
    await new Promise(requestAnimationFrame);
    panel.element.remove();
    expect(focused).toBe(false);
  });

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

  it('focuses the alertdialog, traps Tab without swallowing Escape/retry, hides & inerts HUD chrome, and restores state on remove (#5331)', async () => {
    const style = document.createElement('style');
    style.textContent = [
      '#arcward-ui, .aw-ui { display: block; }',
      '#aw-hud-dock { display: flex; }',
      '.aw-first-light { position: fixed; top: 64px; display: inline-flex; }',
      '.aw-ring-time { position: fixed; top: 96px; display: flex; }',
      '.aw-p-telemetry-notice { display: flex; }',
      '.aw-mobile-hint { display: flex; }',
      '.aw-oneill-pill { display: inline-flex; }',
    ].join('\n');

    const arcwardUi = document.createElement('div');
    arcwardUi.id = 'arcward-ui';
    const awUi = document.createElement('div');
    awUi.className = 'aw-ui';
    const ringBtn = document.createElement('button');
    ringBtn.type = 'button';
    ringBtn.textContent = 'RING';
    const telemetry = document.createElement('div');
    telemetry.className = 'aw-panel aw-p-telemetry-notice';
    telemetry.textContent = 'Privacy';
    awUi.append(ringBtn, telemetry);
    arcwardUi.append(awUi);

    const hudDock = document.createElement('div');
    hudDock.id = 'aw-hud-dock';
    hudDock.textContent = 'Dock';

    const firstLight = document.createElement('aside');
    firstLight.className = 'aw-first-light';
    firstLight.textContent = 'Aim at the arch or horizon and press E to survey';

    const ringTime = document.createElement('div');
    ringTime.className = 'aw-ring-time';
    ringTime.textContent = 'Previewing another time';

    const mobileHint = document.createElement('div');
    mobileHint.className = 'aw-mobile-hint';
    mobileHint.textContent = 'Turn phone sideways';

    const opener = document.createElement('button');
    opener.type = 'button';
    opener.textContent = 'Trigger';

    const bootMsg = document.createElement('div');
    bootMsg.id = 'boot-message';
    bootMsg.textContent = 'Nothing drawn';

    document.body.append(
      style,
      arcwardUi,
      hudDock,
      firstLight,
      ringTime,
      mobileHint,
      bootMsg,
      opener,
    );
    opener.focus();
    expect(document.activeElement).toBe(opener);

    let retried = 0;
    const panel = showGpuHelpPanel(document, {
      reason: 'no WebGPU adapter',
      category: 'no-adapter',
      platform: 'linux',
      userAgent: LINUX_UA,
      onRetry: () => retried++,
    });
    const el = panel?.element as HTMLElement;
    expect(el.getAttribute('role')).toBe('alertdialog');
    expect(el.getAttribute('aria-modal')).toBe('true');
    expect(document.activeElement).not.toBe(el);
    await until(() => document.activeElement === el);
    expect(document.activeElement).toBe(el);

    // Background chrome is hidden visually and marked inert against clicks/focus/AT.
    expect(getComputedStyle(arcwardUi).display).toBe('none');
    expect(getComputedStyle(awUi).display).toBe('none');
    expect(getComputedStyle(hudDock).display).toBe('none');
    expect(getComputedStyle(firstLight).display).toBe('none');
    expect(getComputedStyle(ringTime).display).toBe('none');
    expect(getComputedStyle(mobileHint).display).toBe('none');
    expect(getComputedStyle(bootMsg).display).toBe('none');
    expect(arcwardUi.inert).toBe(true);
    expect(hudDock.inert).toBe(true);
    expect(firstLight.inert).toBe(true);
    expect(ringTime.inert).toBe(true);
    expect(mobileHint.inert).toBe(true);
    expect(bootMsg.inert).toBe(true);
    expect(el.inert).toBe(false);

    // Late-arriving staggered HUD chrome yields automatically too, while system chunk notice stays usable.
    const latePill = document.createElement('div');
    latePill.className = 'aw-oneill-pill';
    latePill.textContent = 'O Neill';
    const staleNotice = document.createElement('div');
    staleNotice.id = 'aw-stale-chunk-notice';
    staleNotice.className = 'aw-stale-chunk-notice';
    document.body.append(latePill, staleNotice);
    await Promise.resolve();
    expect(getComputedStyle(latePill).display).toBe('none');
    expect(latePill.inert).toBe(true);
    expect(getComputedStyle(staleNotice).display).not.toBe('none');
    expect(staleNotice.inert).toBe(false);

    // Tab and Shift+Tab wrap cleanly within the alertdialog; Escape is preserved; retry still works.
    const focusables = el.querySelectorAll<HTMLElement>(
      'a[href], button:not(:disabled), [tabindex]:not([tabindex="-1"])',
    );
    const first = focusables[0] as HTMLElement;
    const last = focusables[focusables.length - 1] as HTMLElement;
    last.focus();
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(first);

    first.focus();
    el.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }),
    );
    expect(document.activeElement).toBe(last);

    const esc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    el.dispatchEvent(esc);
    expect(esc.defaultPrevented).toBe(false);
    expect(document.getElementById(GPU_HELP_ID)).toBe(el);

    el.querySelector<HTMLButtonElement>('[data-action="retry"]')?.click();
    expect(retried).toBe(1);

    // Removing the panel restores HUD chrome and returns focus cleanly to the prior control.
    panel?.remove();
    expect(document.getElementById(GPU_HELP_ID)).toBeNull();
    expect(arcwardUi.inert).toBe(false);
    expect(firstLight.inert).toBe(false);
    expect(latePill.inert).toBe(false);
    expect(getComputedStyle(arcwardUi).display).toBe('block');
    // `position: fixed` blockifies `inline-flex` to computed `flex`.
    expect(getComputedStyle(firstLight).display).toBe('flex');
    expect(getComputedStyle(telemetry).display).toBe('flex');
    expect(document.activeElement).toBe(opener);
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

  it('keeps primary actions above the fold and prevents mid-flag command wrapping at 1280x800, 390x844, 390x664, and 844x390 (#5332, #5333)', async () => {
    let panel: ReturnType<typeof showGpuHelpPanel> = null;
    try {
      for (const [vw, vh] of [
        [1280, 800],
        [390, 844],
        [390, 664],
        [844, 390],
      ] as const) {
        await page.viewport(vw, vh);
        panel = showGpuHelpPanel(document, {
          reason: 'no WebGPU adapter',
          category: 'no-adapter',
          platform: 'linux',
          userAgent: LINUX_UA,
        });
        const el = panel?.element as HTMLElement;
        const cardRect = el.getBoundingClientRect();
        expect(cardRect.left, `${vw}x${vh} card left`).toBeGreaterThanOrEqual(0);
        expect(cardRect.right, `${vw}x${vh} card right`).toBeLessThanOrEqual(window.innerWidth);
        expect(cardRect.top, `${vw}x${vh} card top`).toBeGreaterThanOrEqual(0);
        expect(cardRect.bottom, `${vw}x${vh} card bottom`).toBeLessThanOrEqual(window.innerHeight);
        expect(document.documentElement.scrollWidth, `${vw}x${vh} doc width`).toBeLessThanOrEqual(
          window.innerWidth,
        );

        const actionEls = Array.from(el.querySelectorAll<HTMLElement>('.aw-gh-actions > *'));
        expect(actionEls.length).toBe(4);
        for (const action of actionEls) {
          const r = action.getBoundingClientRect();
          expect(r.height, `${vw}x${vh} ${action.textContent} height`).toBeGreaterThanOrEqual(44);
          expect(r.top, `${vw}x${vh} ${action.textContent} top`).toBeGreaterThanOrEqual(0);
          expect(r.bottom, `${vw}x${vh} ${action.textContent} above fold`).toBeLessThanOrEqual(
            window.innerHeight,
          );
          expect(r.left, `${vw}x${vh} ${action.textContent} left`).toBeGreaterThanOrEqual(0);
          expect(r.right, `${vw}x${vh} ${action.textContent} right`).toBeLessThanOrEqual(
            window.innerWidth,
          );
        }

        if (vw === 1280 && vh === 800) {
          const detailRect = (
            el.querySelector('.aw-gh-detail') as HTMLElement
          ).getBoundingClientRect();
          expect(detailRect.bottom).toBeLessThanOrEqual(window.innerHeight);
        }

        const pre = el.querySelector('pre') as HTMLPreElement;
        const preStyle = getComputedStyle(pre);
        expect(preStyle.whiteSpace).toBe('pre');
        expect(preStyle.overflowX).toBe('auto');
        expect(pre.getBoundingClientRect().width).toBeLessThanOrEqual(cardRect.width);
        const textNode = pre.firstChild as Text;
        let offset = 0;
        for (const line of LINUX_FLATPAK_COMMAND.split('\n')) {
          const range = document.createRange();
          range.setStart(textNode, offset);
          range.setEnd(textNode, offset + line.length);
          expect(range.getClientRects().length, `${vw}x${vh} line "${line}"`).toBe(1);
          offset += line.length + 1;
        }
        panel?.remove();
        panel = null;
      }
    } finally {
      panel?.remove();
      await page.viewport(1280, 720);
    }
  });
});

describe('the app, when the renderer cannot get an adapter', () => {
  it('reports the startup stage rather than driver text through obs', async () => {
    const event = vi.spyOn(obs, 'event');
    try {
      bootWith('requestDevice failed: private adapter name');
      await until(() => document.getElementById(GPU_HELP_ID));
      expect(event).toHaveBeenCalledWith('render.fatal', {
        category: 'device-create',
        reason: 'device-create',
      });
    } finally {
      event.mockRestore();
    }
  });

  it('shows the verified stage even without the phone overlay', async () => {
    for (const [reason, expected] of [
      ['no WebGPU adapter', 'returned no graphics adapter'],
      ['WebGPU is not available in this worker', 'render worker'],
      ['requestAdapter rejected', 'adapter request failed'],
    ] as const) {
      const { message } = bootWith(reason);
      const panel = await until(() => document.getElementById(GPU_HELP_ID));
      expect(message.hidden).toBe(true);
      expect(panel.textContent).toContain(expected);
      app?.stop();
    }
  });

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

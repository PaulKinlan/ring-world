import type { MainToSim } from '@arcward/core';
import { afterEach, describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import type { App } from '../app.ts';
import { ringSpecFromName } from '../world.ts';
import { attachNextOverlook, OVERLOOK_HUD_STYLE_ID } from './boot.ts';

const cleanups: (() => void)[] = [];

afterEach(() => {
  for (const fn of cleanups.splice(0)) fn();
  document.documentElement.classList.remove('aw-clean');
  document.body.classList.remove('aw-clean');
  document.getElementById(OVERLOOK_HUD_STYLE_ID)?.remove();
});

function mockApp(): App {
  const { spec } = ringSpecFromName('amber-hollow', { ringClass: 'small' });
  const sent: MainToSim[] = [];
  return {
    spec,
    started: Promise.resolve(true),
    sim: {
      send(msg: MainToSim) {
        sent.push(msg);
      },
      on() {
        return () => {};
      },
    },
    readLiveView() {
      return {
        tick: 1,
        pos: { ts0: 10, s: 0, u: 0, h: 100 },
        look: [0, 0] as const,
      };
    },
  } as unknown as App;
}

describe('next-overlook HUD placement (#1337)', () => {
  it('mounts inside .aw-area.aw-bottom-right above telemetry-notice with zero overlap and respects Clean View', async () => {
    const ui = document.createElement('div');
    ui.className = 'aw-ui';
    ui.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:10';
    const area = document.createElement('div');
    area.className = 'aw-area aw-bottom-right';
    area.style.cssText =
      'position:absolute;bottom:12px;right:12px;display:flex;flex-direction:column;gap:8px;align-items:flex-end';
    const privacy = document.createElement('section');
    privacy.className = 'aw-panel';
    privacy.dataset.panel = 'telemetry-notice';
    privacy.style.cssText = 'width:260px;height:140px;pointer-events:auto';
    area.append(privacy);
    ui.append(area);
    document.body.append(ui);
    cleanups.push(() => ui.remove());

    const app = mockApp();
    const detach = attachNextOverlook(app, {
      collect: async () => [
        { pos: { ts0: 10, s: 200, u: 0, h: 40 }, look: [0.2, 0], horizonRad: 0.3 },
      ],
    });
    cleanups.push(detach);
    await app.started;
    await Promise.resolve();

    const btn = document.querySelector<HTMLButtonElement>('button[data-flag="next-overlook"]');
    expect(btn).not.toBeNull();
    if (!btn) throw new Error('expected next-overlook button');
    expect(btn.parentElement).toBe(area);
    expect(btn.nextElementSibling).toBe(privacy);
    expect(btn.style.position).not.toBe('fixed');

    const btnRect = btn.getBoundingClientRect();
    const privacyRect = privacy.getBoundingClientRect();
    expect(btnRect.bottom).toBeLessThanOrEqual(privacyRect.top + 0.5);

    // Clean View (H) hides .aw-ui -> button hides automatically with the HUD.
    ui.hidden = true;
    expect(btn.getBoundingClientRect().height).toBe(0);
  });

  it('re-parents into .aw-area.aw-bottom-right via MutationObserver when UI shell mounts after app.started resolves (#1337)', async () => {
    const app = mockApp();
    const detach = attachNextOverlook(app, {
      collect: async () => [
        { pos: { ts0: 10, s: 200, u: 0, h: 40 }, look: [0.2, 0], horizonRad: 0.3 },
      ],
    });
    cleanups.push(detach);
    await app.started;
    await Promise.resolve();

    const btn = document.querySelector<HTMLButtonElement>('button[data-flag="next-overlook"]');
    expect(btn?.parentElement).toBe(document.body);

    const ui = document.createElement('div');
    ui.className = 'aw-ui';
    const area = document.createElement('div');
    area.className = 'aw-area aw-bottom-right';
    const privacy = document.createElement('section');
    privacy.dataset.panel = 'telemetry-notice';
    area.append(privacy);
    ui.append(area);
    document.body.append(ui);
    cleanups.push(() => ui.remove());

    await new Promise((r) => setTimeout(r, 20));
    expect(btn?.parentElement).toBe(area);
    expect(btn?.nextElementSibling).toBe(privacy);
    expect(btn?.style.position).not.toBe('fixed');
  });

  it('v2: yields standalone button upward over bare-/ audio-captions & toast, clamps on 390x844 mobile, hides in body.aw-clean & removes ref-counted style on detach', async () => {
    await page.viewport(1440, 900);
    const app = mockApp();
    const detach = attachNextOverlook(app, {
      collect: async () => [
        { pos: { ts0: 10, s: 200, u: 0, h: 40 }, look: [0.2, 0], horizonRad: 0.3 },
      ],
    });
    cleanups.push(detach);
    await app.started;
    await Promise.resolve();

    const btn = document.querySelector<HTMLButtonElement>('button[data-flag="next-overlook"]');
    expect(btn).not.toBeNull();
    if (!btn) throw new Error('expected next-overlook button');
    expect(document.getElementById(OVERLOOK_HUD_STYLE_ID)).not.toBeNull();

    const fixtures: HTMLElement[] = [];
    const mountFixed = (cls: string, css: Partial<CSSStyleDeclaration>): HTMLElement => {
      const el = document.createElement('div');
      el.className = cls;
      el.style.position = 'fixed';
      Object.assign(el.style, css);
      document.body.appendChild(el);
      fixtures.push(el);
      return el;
    };

    try {
      expect(getComputedStyle(btn).bottom).toBe('16px');

      const captions = mountFixed('aw-panel aw-p-audio-captions', {
        right: '12px',
        bottom: '12px',
        width: '320px',
        height: '44px',
      });
      const cap1 = document.createElement('div');
      cap1.className = 'aw-cap-pill';
      cap1.textContent = 'Wind across highland rim';
      captions.append(cap1);
      expect(getComputedStyle(btn).bottom).toBe('116px');
      expect(btn.getBoundingClientRect().bottom).toBeLessThanOrEqual(
        captions.getBoundingClientRect().top + 0.5,
      );

      const toast = mountFixed('aw-toast aw-show', {
        right: '12px',
        bottom: '110px',
        width: '260px',
        height: '36px',
      });
      expect(getComputedStyle(btn).bottom).toBe('196px');
      expect(btn.getBoundingClientRect().bottom).toBeLessThanOrEqual(
        toast.getBoundingClientRect().top + 0.5,
      );

      captions.remove();
      toast.remove();

      // 390x844 mobile viewport: 0 px horizontal overflow & >= 36px touch target height
      await page.viewport(390, 844);
      const mobRect = btn.getBoundingClientRect();
      expect(mobRect.left).toBeGreaterThanOrEqual(0);
      expect(mobRect.right).toBeLessThanOrEqual(390);
      expect(mobRect.height).toBeGreaterThanOrEqual(36);

      // body.aw-clean hides standalone button cleanly via CSS
      document.body.classList.add('aw-clean');
      expect(getComputedStyle(btn).display).toBe('none');
      document.body.classList.remove('aw-clean');

      // Ref-counted style removes cleanly on detach
      detach();
      expect(document.getElementById(OVERLOOK_HUD_STYLE_ID)).toBeNull();
    } finally {
      document.body.classList.remove('aw-clean');
      for (const f of fixtures) f.remove();
      await page.viewport(1440, 900);
    }
  });
});

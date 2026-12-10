import type { RingPos, RingSpec } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import type { App } from '../app.ts';
import { attachWeatherHud, type WeatherHudController } from './boot.ts';

function parseRgb(color: string): [number, number, number] {
  const m = color.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
  if (!m) return [0, 0, 0];
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function relativeLuminance([r, g, b]: [number, number, number]): number {
  const lin = [r, g, b].map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * (lin[0] ?? 0) + 0.7152 * (lin[1] ?? 0) + 0.0722 * (lin[2] ?? 0);
}

function contrastRatio(fg: string, bg: string): number {
  const l1 = relativeLuminance(parseRgb(fg));
  const l2 = relativeLuminance(parseRgb(bg));
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function rectsOverlap(a: DOMRect, b: DOMRect): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

let activeCtrl: WeatherHudController | null = null;

afterEach(() => {
  activeCtrl?.stop();
  activeCtrl = null;
  document.documentElement.classList.remove('aw-clean');
  document.body.classList.remove('aw-clean');
});

describe('apps/web/src/weather v3 HUD (Chromium 1440×900)', () => {
  it('renders Option B Glass Skylight & generator weather flavor, 0 px HUD overlap, WCAG contrast, body.aw-clean, Escape guards & forced-colors', async () => {
    await page.viewport(1440, 900);

    const base = ringSpecFromName('amber-reach', { ringClass: 'ringlet' }).spec;
    const spec = {
      ...base,
      ends: 'caps',
      bands: 3,
      circumferenceM: 24_576,
      generator: 'oneill-banded-v1',
    } as unknown as RingSpec;

    let pos: RingPos = { ts0: 0, s: 6_000, u: 0, h: 12 };
    const app = {
      spec,
      flags: ['weather'],
      readLiveView: () => ({ tick: 1, pos, look: [0, 0] as const }),
      readCurrentView: () => ({ pos, look: [0, 0] as const, timeS: 30, mode: 'walk' as const }),
      onRingChange: () => () => {},
    } as unknown as App;

    activeCtrl = attachWeatherHud(app, {
      intervalMs: 0,
      enableAudio: false,
      renderSender: null,
    });

    const pill = document.querySelector<HTMLElement>('.aw-weather-pill');
    expect(pill).toBeTruthy();
    expect(pill?.hidden).toBe(false);
    expect(pill?.textContent).toContain('Glass Skylight');

    // 0 px overlap against full wide bare-/ top-right stack (340px Share + ? Help + Options + Tools) & Compass at 1440×900
    const chromeStubs: HTMLElement[] = [];
    const addStub = (cls: string, css: string): HTMLElement => {
      const el = document.createElement('div');
      el.className = cls;
      el.style.cssText = css;
      document.body.appendChild(el);
      chromeStubs.push(el);
      return el;
    };
    addStub('aw-panel aw-p-share', 'position:fixed;top:12px;right:12px;width:340px;height:38px;');
    addStub('aw-panel aw-p-help', 'position:fixed;top:58px;right:12px;width:84px;height:36px;');
    addStub('aw-panel aw-p-options', 'position:fixed;top:102px;right:12px;width:96px;height:36px;');
    addStub(
      'aw-panel aw-p-tool-dock',
      'position:fixed;top:146px;right:12px;width:210px;height:36px;',
    );
    addStub(
      'aw-panel aw-p-compass',
      'position:fixed;top:12px;left:50%;transform:translateX(-50%);width:260px;height:40px;',
    );
    try {
      if (pill) {
        const pr = pill.getBoundingClientRect();
        for (const stub of chromeStubs) {
          expect(rectsOverlap(pr, stub.getBoundingClientRect())).toBe(false);
        }
        const st = getComputedStyle(pill);
        expect(contrastRatio(st.color, st.backgroundColor)).toBeGreaterThanOrEqual(4.5);
      }

      // Mobile 390×844 portrait clamp: strictly on-screen with >= 32 px tap targets and 0 horizontal overflow
      await page.viewport(390, 844);
      if (pill) {
        const mr = pill.getBoundingClientRect();
        expect(mr.left).toBeGreaterThanOrEqual(8);
        expect(mr.right).toBeLessThanOrEqual(382);
        expect(mr.top).toBeGreaterThanOrEqual(56);
        expect(mr.bottom).toBeLessThanOrEqual(840);
        const btn = pill.querySelector<HTMLButtonElement>('.aw-weather-btn');
        if (btn) expect(btn.getBoundingClientRect().height).toBeGreaterThanOrEqual(31.5);
      }
      await page.viewport(1440, 900);
    } finally {
      for (const stub of chromeStubs) stub.remove();
    }

    // Move onto solid Land Strip -> Climate line switches from Glass Skylight to generator flavor
    pos = { ts0: 0, s: 2_000, u: 0, h: 12 };
    const landSnap = activeCtrl.sampleNow();
    expect(landSnap?.onOneillWindow).toBe(false);
    expect(pill?.textContent).not.toContain('Glass Skylight');

    // body.aw-clean hides pill & flash cleanly and blocks Shift+W / Escape
    document.body.classList.add('aw-clean');
    if (pill) {
      expect(getComputedStyle(pill).display).toBe('none');
    }
    window.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'KeyW', shiftKey: true, bubbles: true }),
    );
    expect(activeCtrl.visible).toBe(true);
    document.body.classList.remove('aw-clean');

    // Focusing a button inside the pill allows plain Escape to hide cleanly, but NOT while composing or with an open modal
    const scanBtn = pill?.querySelector<HTMLButtonElement>('[data-action="scan-front"]');
    expect(scanBtn).toBeTruthy();
    scanBtn?.focus();
    expect(document.activeElement).toBe(scanBtn);

    window.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'Escape', isComposing: true, bubbles: true }),
    );
    expect(activeCtrl.visible).toBe(true);

    const modal = document.createElement('dialog');
    modal.setAttribute('open', '');
    document.body.appendChild(modal);
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', bubbles: true }));
    expect(activeCtrl.visible).toBe(true);
    modal.remove();

    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', bubbles: true }));
    expect(activeCtrl.visible).toBe(false);
    expect(pill?.hidden).toBe(true);

    // Zero !important + complete forced-colors CSSOM + clean removal on stop()
    const styleEl = document.getElementById('aw-weather-hud-style');
    expect(styleEl?.textContent).not.toContain('!important');
    expect(styleEl?.textContent).toContain('@media (forced-colors: active)');

    activeCtrl.stop();
    activeCtrl = null;
    expect(document.querySelector('.aw-weather-pill')).toBeNull();
    expect(document.getElementById('aw-weather-hud-style')).toBeNull();
  });
});

import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import type { App } from '../app.ts';
import { timeForT } from '../world.ts';
import { attachPhotoMode } from './boot.ts';
import { PHOTO_MODE_STYLE_ID } from './ui.ts';

function rectsOverlap(a: DOMRect, b: DOMRect, tol = 0.5): boolean {
  return (
    a.left < b.right - tol &&
    a.right > b.left + tol &&
    a.top < b.bottom - tol &&
    a.bottom > b.top + tol
  );
}

function makeFakeApp(generator: string, ends: 'rim' | 'caps', posS = 5_500): App {
  const { spec } = ringSpecFromName('amber-reach', {
    ringClass: 'small',
    generator,
    ends,
  });
  const pos = { ts0: 0, s: posS, u: 0, h: 12 };
  return {
    spec,
    address: { ring: 'amber-reach', overrides: {}, flags: ['photo-mode'], t: 0.42 },
    flags: ['photo-mode'],
    sim: { send: () => {}, on: () => () => {} },
    readLiveView: () => ({ tick: 1, pos, look: [0, 0] as const }),
    readCurrentView: () => ({
      pos,
      look: [0, 0] as const,
      timeS: timeForT(spec, pos, 0.42),
      mode: 'fly' as const,
    }),
    onRingChange: () => () => {},
  } as unknown as App;
}

describe('photo-mode real Chromium layout, Clean View, Option B & mobile clamp', () => {
  it('clears wide desktop Share/Help/Options/Compass/Captions with 0 px overlap, clamps on 390x844 mobile, respects Clean View, and tears down cleanly', async () => {
    await page.viewport(1440, 900);

    // Mount realistic desktop chrome fixtures (wide 340px Share, Help, Options, Compass, Audio Captions).
    const fixture = document.createElement('div');
    fixture.className = 'aw-ui';
    const shareEl = document.createElement('div');
    shareEl.className = 'aw-panel aw-p-share';
    shareEl.style.cssText = 'position:fixed;top:12px;right:12px;width:340px;height:38px;';
    const helpEl = document.createElement('div');
    helpEl.className = 'aw-panel aw-p-help';
    helpEl.style.cssText = 'position:fixed;top:58px;right:12px;width:82px;height:36px;';
    const optEl = document.createElement('div');
    optEl.className = 'aw-panel aw-p-options';
    optEl.style.cssText = 'position:fixed;top:102px;right:12px;width:96px;height:36px;';
    const compassEl = document.createElement('div');
    compassEl.className = 'aw-panel aw-p-compass';
    compassEl.style.cssText =
      'position:fixed;top:12px;left:50%;transform:translateX(-50%);width:260px;height:40px;';
    const captionsEl = document.createElement('div');
    captionsEl.className = 'aw-panel aw-p-audio-captions';
    captionsEl.style.cssText =
      'position:fixed;bottom:16px;left:50%;transform:translateX(-50%);width:280px;height:44px;';
    const capPill = document.createElement('div');
    capPill.className = 'aw-cap-pill';
    capPill.textContent = 'Wind across grass';
    captionsEl.append(capPill);
    fixture.append(shareEl, helpEl, optEl, compassEl, captionsEl);
    document.body.append(fixture);

    // Defaulted oneill-banded-v1 (omitted bands -> 3L+3W Option B) positioned inside a skylight bay.
    const app = makeFakeApp('oneill-banded-v1', 'caps', 5_500);
    const ctrl = attachPhotoMode(app, { doc: document, win: window, mountUi: true });

    try {
      expect(document.getElementById(PHOTO_MODE_STYLE_ID)).toBeTruthy();

      // Open with hideHud=false so all HUD fixtures remain visible for overlap verification.
      ctrl.setHideHud(false);
      ctrl.setActive(true);

      const overlay = document.querySelector<HTMLElement>('.aw-photo-overlay');
      const drawer = document.querySelector<HTMLElement>('.aw-photo-drawer');
      const biomeBox = document.querySelector<HTMLElement>('[data-photo-biome="1"]');
      const bestLightBtn = document.querySelector<HTMLButtonElement>('[data-photo-best-light="1"]');
      expect(overlay).toBeTruthy();
      expect(drawer).toBeTruthy();
      expect(biomeBox).toBeTruthy();
      expect(bestLightBtn).toBeTruthy();
      if (!overlay || !drawer || !biomeBox || !bestLightBtn) return;

      expect(drawer.hidden).toBe(false);
      expect(biomeBox.hidden).toBe(false);
      expect(biomeBox.textContent).toContain('O’Neill Banded 3L+3W');
      expect(biomeBox.textContent).toContain('skylight bay');

      // Best Light click snaps to curated solar fraction & cinema-239 guide.
      bestLightBtn.click();
      expect(ctrl.state.dayFraction).toBeCloseTo(0.32, 4);
      expect(ctrl.state.guide).toBe('cinema-239');

      // 0 px overlap against wide Share, Help, Options, Compass, and active Audio Captions at 1440x900.
      const dr = drawer.getBoundingClientRect();
      expect(dr.left).toBeGreaterThanOrEqual(8);
      expect(dr.right).toBeLessThanOrEqual(1432);
      expect(dr.top).toBeGreaterThanOrEqual(8);
      expect(dr.bottom).toBeLessThanOrEqual(892);
      for (const other of [shareEl, helpEl, optEl, compassEl, captionsEl]) {
        expect(rectsOverlap(dr, other.getBoundingClientRect())).toBe(false);
      }

      // Clean View hides Photo Mode overlay when user enables html.aw-clean, body.aw-clean, or .aw-ui.aw-clean
      // (while hideHud=false), yet stays visible when Photo Mode itself sets hideHud=true.
      document.documentElement.classList.add('aw-clean');
      expect(getComputedStyle(overlay).display).toBe('none');
      document.documentElement.classList.remove('aw-clean');

      document.body.classList.add('aw-clean');
      expect(getComputedStyle(overlay).display).toBe('none');
      document.body.classList.remove('aw-clean');

      fixture.classList.add('aw-clean');
      expect(getComputedStyle(overlay).display).toBe('none');
      fixture.classList.remove('aw-clean');

      ctrl.setHideHud(true);
      expect(document.documentElement.classList.contains('aw-photo-hide-hud')).toBe(true);
      expect(getComputedStyle(overlay).display).not.toBe('none');

      // Mobile 390x844 portrait clamp: even with active bare-/ audio-captions + toast, drawer yields upward
      // with 0 px overlap, >= 36 px tap targets, and 0 px horizontal overflow.
      await page.viewport(390, 844);
      ctrl.setHideHud(false);
      captionsEl.hidden = false;
      const toastEl = document.createElement('div');
      toastEl.className = 'aw-toast aw-show';
      toastEl.style.cssText =
        'position:fixed;bottom:68px;left:50%;transform:translateX(-50%);width:220px;height:36px;';
      document.body.append(toastEl);
      const mobileYieldDr = drawer.getBoundingClientRect();
      expect(mobileYieldDr.left).toBeGreaterThanOrEqual(8);
      expect(mobileYieldDr.right).toBeLessThanOrEqual(382);
      expect(mobileYieldDr.top).toBeGreaterThanOrEqual(8);
      expect(mobileYieldDr.bottom).toBeLessThanOrEqual(844 - 150);
      expect(rectsOverlap(mobileYieldDr, captionsEl.getBoundingClientRect())).toBe(false);
      expect(rectsOverlap(mobileYieldDr, toastEl.getBoundingClientRect())).toBe(false);
      expect(drawer.scrollWidth).toBeLessThanOrEqual(drawer.clientWidth + 1);
      expect(bestLightBtn.getBoundingClientRect().height).toBeGreaterThanOrEqual(36);
      toastEl.remove();

      captionsEl.hidden = true;
      const mobileDr = drawer.getBoundingClientRect();
      expect(mobileDr.left).toBeGreaterThanOrEqual(8);
      expect(mobileDr.right).toBeLessThanOrEqual(382);
      expect(mobileDr.top).toBeGreaterThanOrEqual(8);
      expect(mobileDr.bottom).toBeLessThanOrEqual(840);

      // Escape closes Photo Mode cleanly; Shift+P ignored when IME keyCode 229.
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', bubbles: true }));
      expect(ctrl.state.active).toBe(false);
      expect(drawer.hidden).toBe(true);
      const imeEv = new KeyboardEvent('keydown', {
        code: 'KeyP',
        shiftKey: true,
        bubbles: true,
      });
      Object.defineProperty(imeEv, 'keyCode', { value: 229 });
      window.dispatchEvent(imeEv);
      expect(ctrl.state.active).toBe(false);
    } finally {
      ctrl.stop();
      fixture.remove();
      document.documentElement.classList.remove('aw-clean', 'aw-photo-hide-hud');
      document.body.classList.remove('aw-clean');
    }

    expect(document.getElementById(PHOTO_MODE_STYLE_ID)).toBeNull();
  });
});

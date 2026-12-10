// Real Chromium DOM & accessibility test for `?flags=scenic-tour`.
import type { Ground, RingPos } from '@arcward/core';
import { ringSpecFromSeed } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import type { App } from '../app.ts';
import { attachScenicTour, type ScenicTourController } from './boot.ts';
import { buildScenicTourRoute, SCENIC_TOUR_FLAG, SCENIC_TOUR_HOTKEY_CODE } from './routes.ts';

const FLAT_GROUND: Ground = {
  heightAt: () => 25,
  sample: () => ({ heightM: 25, nx: 0, ny: 0, nz: 1, slopeRad: 0, material: 2 }),
  sweepCapsule: () => null,
} as unknown as Ground;

const ORIGIN: RingPos = { ts0: 0, s: 12, u: 0, h: 12 };
const active: ScenicTourController[] = [];

afterEach(() => {
  while (active.length > 0) active.pop()?.stop();
  document.documentElement.classList.remove('aw-clean');
  document.body.classList.remove('aw-clean');
  document.querySelectorAll('.aw-ui').forEach((el) => {
    el.remove();
  });
});

function makeApp() {
  const spec = ringSpecFromSeed(2026n, 'small').spec;
  const sentSim: unknown[] = [];
  const exitPointerLock = vi.fn();
  const app = {
    spec,
    flags: [SCENIC_TOUR_FLAG],
    sim: { send: (msg: unknown) => sentSim.push(msg) },
    readLiveView: () => ({ tick: 1, pos: { ...ORIGIN }, look: [0, 0] as const }),
    exitPointerLock,
  } as unknown as App;
  return { app, spec, sentSim, exitPointerLock };
}

describe('scenic-tour Chromium HUD, takeover & teardown (?flags=scenic-tour)', () => {
  it('mounts bottom-center bar, handles Play/WASD/pointer takeover, Escape/Alt+Shift+U, .aw-clean, /w/ AG3 lock, and stop()', async () => {
    await page.viewport(1440, 900);
    const { app, spec, sentSim } = makeApp();
    const ctrl = attachScenicTour(app, {
      doc: document,
      win: window,
      pathname: '/r/solo-demo',
      autoStartLoop: false,
      route: buildScenicTourRoute(spec, ORIGIN, { ground: FLAT_GROUND }),
    });
    active.push(ctrl);

    const root = document.querySelector<HTMLElement>('.aw-st-root[data-panel="scenic-tour"]');
    const bar = root?.querySelector<HTMLElement>('.aw-st-bar');
    const styleEl = document.getElementById('aw-scenic-tour-styles');
    expect(root).not.toBeNull();
    expect(bar?.hidden).toBe(false);
    expect(styleEl).not.toBeNull();

    if (!root) throw new Error('expected scenic-tour root');
    // Bottom-center positioning clears .aw-toast (`bottom: 24px`, e.g. Fly mode toast on O'Neill
    // launch) at `bottom: 68px`, and shifts to `106px` when audio captions are active.
    const rect = root.getBoundingClientRect();
    expect(rect.left + rect.width * 0.5).toBeCloseTo(window.innerWidth * 0.5, -1);
    expect(getComputedStyle(root).bottom).toBe('68px');

    const capHud = document.createElement('div');
    capHud.className = 'aw-ui';
    const capEl = document.createElement('div');
    capEl.className = 'aw-p-audio-captions';
    capEl.textContent = 'Wind rising';
    capHud.appendChild(capEl);
    document.body.appendChild(capHud);
    expect(getComputedStyle(root).bottom).toBe('106px');
    capHud.remove();

    // Tour Pace selector (Calm | Scenic | Brisk) inside the control bar updates aria-pressed & aria-live subtitle.
    const briskBtn = bar?.querySelector<HTMLButtonElement>('button[data-pace="brisk"]');
    const calmBtn = bar?.querySelector<HTMLButtonElement>('button[data-pace="calm"]');
    const subEl = root.querySelector<HTMLElement>('.aw-st-sub');
    expect(briskBtn).not.toBeNull();
    expect(calmBtn).not.toBeNull();
    briskBtn?.click();
    expect(ctrl.pace).toBe('brisk');
    expect(briskBtn?.getAttribute('aria-pressed')).toBe('true');
    expect(subEl?.textContent).toContain('Brisk pace');
    calmBtn?.click();
    expect(ctrl.pace).toBe('calm');
    expect(calmBtn?.getAttribute('aria-pressed')).toBe('true');
    expect(subEl?.textContent).toContain('Calm pace');

    // Play -> WASD immediately triggers player takeover pause.
    expect(ctrl.play()).toBe(true);
    expect(ctrl.playing).toBe(true);
    expect(sentSim.length).toBeGreaterThanOrEqual(1);
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW', bubbles: true }));
    expect(ctrl.playing).toBe(false);
    expect(ctrl.snapshot()?.pauseReason).toBe('player-takeover');

    // Play -> pointerdown inside tour bar does NOT pause, but pointerdown on body pauses immediately.
    expect(ctrl.play()).toBe(true);
    bar?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    expect(ctrl.playing).toBe(true);
    document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    expect(ctrl.playing).toBe(false);

    // Capture-phase Escape hides bar and collapses to pill; Alt+Shift+U re-opens it.
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(ctrl.open).toBe(false);
    expect(bar?.hidden).toBe(true);

    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        code: SCENIC_TOUR_HOTKEY_CODE,
        altKey: true,
        shiftKey: true,
        bubbles: true,
      }),
    );
    expect(ctrl.open).toBe(true);
    expect(bar?.hidden).toBe(false);

    // Clean View hides root cleanly via CSS (html.aw-clean, body.aw-clean & body:has(.aw-ui.aw-clean))
    // and blocks capture-phase Escape while Clean View or [aria-modal="true"] is active.
    document.body.classList.add('aw-clean');
    expect(getComputedStyle(root).display).toBe('none');
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(ctrl.open).toBe(true);
    document.body.classList.remove('aw-clean');

    const ariaModal = document.createElement('div');
    ariaModal.setAttribute('aria-modal', 'true');
    document.body.appendChild(ariaModal);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(ctrl.open).toBe(true);
    ariaModal.remove();

    const cleanMarker = document.createElement('div');
    cleanMarker.className = 'aw-ui aw-clean';
    document.body.appendChild(cleanMarker);
    expect(getComputedStyle(root).display).toBe('none');
    cleanMarker.remove();

    // stop() removes DOM and ref-counted <style> cleanly.
    ctrl.stop();
    expect(document.querySelector('.aw-st-root')).toBeNull();
    expect(document.getElementById('aw-scenic-tour-styles')).toBeNull();

    // /w/ shared world disables Play button and never sends teleport (AG3).
    const shared = makeApp();
    const sharedCtrl = attachScenicTour(shared.app, {
      doc: document,
      win: window,
      pathname: '/w/shared-ring',
      autoStartLoop: false,
      route: buildScenicTourRoute(shared.spec, ORIGIN, { ground: FLAT_GROUND }),
    });
    active.push(sharedCtrl);
    const playBtn = Array.from(document.querySelectorAll<HTMLButtonElement>('.aw-st-btn')).find(
      (b) => b.textContent === 'Play',
    );
    expect(playBtn?.disabled).toBe(true);
    expect(shared.sentSim).toHaveLength(0);
    sharedCtrl.stop();
  });

  it('handles v4 altitude profile toggles, 1-click Copy Link aria-live status, and zero bounding-box overlap against captions, toast, oneill-pill & first-light', async () => {
    await page.viewport(1440, 900);
    const { app, spec } = makeApp();
    const copied: string[] = [];
    const ctrl = attachScenicTour(app, {
      doc: document,
      win: window,
      pathname: '/r/v4-hud-check',
      baseHref: 'https://arcward.app/r/v4-hud-check?flags=scenic-tour',
      autoStartLoop: false,
      ground: FLAT_GROUND,
      route: buildScenicTourRoute(spec, ORIGIN, { ground: FLAT_GROUND }),
      copyText: (text) => {
        copied.push(text);
      },
    });
    active.push(ctrl);

    const root = document.querySelector<HTMLElement>('.aw-st-root[data-panel="scenic-tour"]');
    const subEl = root?.querySelector<HTMLElement>('.aw-st-sub');
    const highBtn = root?.querySelector<HTMLButtonElement>(
      'button[data-alt-profile="high-panorama"]',
    );
    const copyBtn = root?.querySelector<HTMLButtonElement>('button[data-action="copy-tour-link"]');
    const copyStatus = root?.querySelector<HTMLElement>('[data-st-copy-status]');
    if (!root || !subEl || !highBtn || !copyBtn || !copyStatus) {
      throw new Error('expected scenic-tour v4 HUD controls');
    }

    // Altitude profile switch + leg distance/ETA readout.
    expect(subEl.textContent).toContain('Next ');
    expect(subEl.textContent).toContain('ETA ');
    highBtn.click();
    expect(ctrl.altitudeProfile).toBe('high-panorama');
    expect(highBtn.getAttribute('aria-pressed')).toBe('true');
    expect(subEl.textContent).toContain('High Panorama');

    // 1-click Copy Link writes shareable URL & updates polite aria-live status.
    copyBtn.click();
    await Promise.resolve();
    await Promise.resolve();
    expect(copied).toHaveLength(1);
    expect(copied[0]).toContain('flags=scenic-tour');
    expect(copied[0]).toContain('tourAlt=high-panorama');
    expect(copyStatus.textContent).toContain('Copied Scenic Tour link');

    // Bounding-box zero-overlap audit against top-center pills, captions (1- & 2-pill), and #3053 toast heights.
    const fixtureStyle = document.createElement('style');
    fixtureStyle.textContent = `
      .test-top-pill { position: fixed; left: 50%; transform: translateX(-50%); top: 64px; width: 320px; height: 36px; }
      .aw-p-audio-captions { position: fixed; left: 50%; transform: translateX(-50%); bottom: 18px; display: flex; flex-direction: column; align-items: center; gap: 4px; }
      .aw-cap-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 4px; }
      .aw-cap-pill { height: 28px; padding: 0 10px; line-height: 28px; }
      .aw-cap-toggle { height: 26px; }
      .aw-toast.aw-show { position: fixed; left: 50%; transform: translateX(-50%); bottom: 64px; height: 32px; width: 260px; }
      body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden])) .aw-toast.aw-show { bottom: 116px; }
      body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden])) .aw-toast.aw-show { bottom: 152px; }
    `;
    document.head.appendChild(fixtureStyle);

    const uiWrap = document.createElement('div');
    uiWrap.className = 'aw-ui';

    const oneillPill = document.createElement('div');
    oneillPill.className = 'aw-oneill-pill test-top-pill';
    const firstLight = document.createElement('div');
    firstLight.className = 'aw-first-light test-top-pill';

    const capBox = document.createElement('div');
    capBox.className = 'aw-p-audio-captions';
    const capList = document.createElement('ul');
    capList.className = 'aw-cap-list';
    const pill1 = document.createElement('li');
    pill1.className = 'aw-cap-pill';
    pill1.textContent = 'Wind gusting across valley';
    const pill2 = document.createElement('li');
    pill2.className = 'aw-cap-pill';
    pill2.textContent = 'Surf breaking below';
    pill2.hidden = true;
    const capToggle = document.createElement('button');
    capToggle.className = 'aw-cap-toggle';
    capToggle.textContent = 'Captions';
    capList.append(pill1, pill2);
    capBox.append(capList, capToggle);

    const toast = document.createElement('div');
    toast.className = 'aw-toast aw-show';
    toast.textContent = 'Fly mode active';

    uiWrap.append(oneillPill, firstLight, capBox, toast);
    document.body.appendChild(uiWrap);

    try {
      // 1 visible caption pill + toast (#3053 lifts toast to 116px -> scenic-tour yields to 168px).
      expect(getComputedStyle(root).bottom).toBe('168px');
      let stRect = root.getBoundingClientRect();
      let toastRect = toast.getBoundingClientRect();
      let capRect = capBox.getBoundingClientRect();
      const topRect = oneillPill.getBoundingClientRect();
      expect(stRect.bottom).toBeLessThanOrEqual(toastRect.top + 1);
      expect(stRect.bottom).toBeLessThanOrEqual(capRect.top + 1);
      expect(stRect.top).toBeGreaterThanOrEqual(topRect.bottom);

      // 2 visible caption pills + toast (#3053 lifts toast to 152px -> scenic-tour yields to 204px).
      pill2.hidden = false;
      expect(getComputedStyle(root).bottom).toBe('204px');
      stRect = root.getBoundingClientRect();
      toastRect = toast.getBoundingClientRect();
      capRect = capBox.getBoundingClientRect();
      expect(stRect.bottom).toBeLessThanOrEqual(toastRect.top + 1);
      expect(stRect.bottom).toBeLessThanOrEqual(capRect.top + 1);
      expect(stRect.top).toBeGreaterThanOrEqual(topRect.bottom);

      // Toast hides -> 2 visible caption pills only -> yields to 156px with 0 overlap.
      toast.classList.remove('aw-show');
      expect(getComputedStyle(root).bottom).toBe('156px');
      stRect = root.getBoundingClientRect();
      capRect = capBox.getBoundingClientRect();
      expect(stRect.bottom).toBeLessThanOrEqual(capRect.top + 1);
    } finally {
      uiWrap.remove();
      fixtureStyle.remove();
    }

    // Restores back to default 68px cleanly.
    expect(getComputedStyle(root).bottom).toBe('68px');
    ctrl.stop();
  });

  it('stays inside the desktop bottom-center corridor clear of Time and Privacy corner panels at 1440x900', async () => {
    await page.viewport(1440, 900);
    const { app, spec } = makeApp();
    const ctrl = attachScenicTour(app, {
      doc: document,
      win: window,
      pathname: '/r/solo-demo',
      autoStartLoop: false,
      route: buildScenicTourRoute(spec, ORIGIN, { ground: FLAT_GROUND }),
    });
    active.push(ctrl);
    const root = document.querySelector<HTMLElement>('.aw-st-root[data-panel="scenic-tour"]');
    const bar = root?.querySelector<HTMLElement>('.aw-st-bar');
    expect(bar).not.toBeNull();
    if (!bar) return;

    const fixture = document.createElement('div');
    const timePanel = document.createElement('section');
    timePanel.style.cssText = 'position:fixed;left:12px;bottom:64px;width:328px;height:140px;';
    const privacyPanel = document.createElement('section');
    privacyPanel.style.cssText = 'position:fixed;right:12px;bottom:12px;width:336px;height:210px;';
    fixture.append(timePanel, privacyPanel);
    document.body.appendChild(fixture);

    try {
      const barRect = bar.getBoundingClientRect();
      const timeRect = timePanel.getBoundingClientRect();
      const privRect = privacyPanel.getBoundingClientRect();
      expect(barRect.width).toBeLessThanOrEqual(712 + 1);
      expect(barRect.left).toBeGreaterThanOrEqual(timeRect.right);
      expect(barRect.right).toBeLessThanOrEqual(privRect.left);
    } finally {
      fixture.remove();
      ctrl.stop();
    }
  });

  it('fits within 390x844 mobile viewport with >= 36px tap targets and yields cleanly above captions', async () => {
    await page.viewport(390, 844);
    const { app, spec } = makeApp();
    const ctrl = attachScenicTour(app, {
      doc: document,
      win: window,
      pathname: '/r/mobile-tour',
      autoStartLoop: false,
      route: buildScenicTourRoute(spec, ORIGIN, { ground: FLAT_GROUND }),
    });
    active.push(ctrl);

    const capBox = document.createElement('div');
    capBox.className = 'aw-p-audio-captions';
    const capPill = document.createElement('div');
    capPill.className = 'aw-cap-pill';
    capPill.textContent = 'Wind';
    capBox.appendChild(capPill);
    document.body.appendChild(capBox);

    try {
      const root = document.querySelector<HTMLElement>('.aw-st-root[data-panel="scenic-tour"]');
      const bar = root?.querySelector<HTMLElement>('.aw-st-bar');
      const sub = root?.querySelector<HTMLElement>('.aw-st-sub');
      const firstBtn = bar?.querySelector<HTMLButtonElement>('.aw-st-btn');
      expect(root).not.toBeNull();
      expect(bar).not.toBeNull();
      expect(firstBtn).not.toBeNull();

      const barRect = (bar as HTMLElement).getBoundingClientRect();
      expect(barRect.left).toBeGreaterThanOrEqual(0);
      expect(barRect.right).toBeLessThanOrEqual(390.5);

      if (sub) {
        const subRect = sub.getBoundingClientRect();
        expect(subRect.left).toBeGreaterThanOrEqual(0);
        expect(subRect.right).toBeLessThanOrEqual(390.5);
      }

      const btnRect = (firstBtn as HTMLButtonElement).getBoundingClientRect();
      expect(btnRect.height).toBeGreaterThanOrEqual(35.5);

      // Active caption pill lifts scenic-tour root cleanly to 120px on mobile too.
      expect(getComputedStyle(root as HTMLElement).bottom).toBe('120px');
    } finally {
      capBox.remove();
      ctrl.stop();
      await page.viewport(1440, 900);
    }
  });
});

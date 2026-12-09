// Real Chromium DOM & accessibility test for `?flags=scenic-tour`.
import type { Ground, RingPos } from '@arcward/core';
import { ringSpecFromSeed } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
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
  it('mounts bottom-center bar, handles Play/WASD/pointer takeover, Escape/Alt+Shift+U, .aw-clean, /w/ AG3 lock, and stop()', () => {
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

    // Clean View hides root cleanly via CSS (`body:has(.aw-ui.aw-clean)`).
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
});

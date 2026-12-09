import { afterEach, describe, expect, it } from 'vitest';
import type { App } from '../app.ts';
import { AUDIO_COMPASS_GLOBAL_KEY, attachAudioCompass } from './boot.ts';

afterEach(() => {
  document.documentElement.classList.remove('aw-clean');
});

describe('audio-compass — Chromium DOM, Alt+Shift+8, capture Escape & zero-overlap placement', () => {
  it('mounts accessible pill/drawer at top-right clear of Share & .aw-bottom-left, toggles via Alt+Shift+8 & Escape, and cleans up on stop()', () => {
    const app = {
      spec: {
        seed: 0x4242n,
        ends: 'caps',
        bands: 3,
        circumferenceM: 20_480,
        radiusM: 3_200,
        widthM: 32_000,
        atmosphere: { density: 1, tintRGB: [0.6, 0.8, 1], haze: 0.2 },
      },
      sim: { on: () => () => {} },
      readLiveView: () => ({
        tick: 1,
        pos: { ts0: 0, s: (20_480 / 6) * 1.5, u: 0, h: 5 },
        look: [0, 0] as const,
      }),
      readCurrentView: () => ({
        pos: { ts0: 0, s: (20_480 / 6) * 1.5, u: 0, h: 5 },
        look: [0, 0] as const,
        timeS: 0,
        mode: 'walk' as const,
      }),
      onRingChange: () => () => {},
    } as unknown as App;

    const ctrl = attachAudioCompass(app, { context: null });
    const host = document.querySelector<HTMLElement>('[data-flag="audio-compass"]');
    expect(host).not.toBeNull();
    expect(document.getElementById('aw-audio-compass-style')).not.toBeNull();

    // Verify top-right placement clears Share | Saved & PERFORMANCE (right: 12px) and .aw-bottom-left.
    const style = window.getComputedStyle(host as HTMLElement);
    expect(style.position).toBe('fixed');
    expect(style.top).toBe('12px');
    expect(style.right).toBe('184px');

    // Alt+Shift+8 opens drawer; verify v2 Habitat/Option-B strip + Cue Category Filter + Radar list.
    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        code: 'Digit8',
        altKey: true,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(ctrl.open).toBe(true);
    expect(document.querySelector('[data-ac-habitat-mode]')?.textContent).toBe('Atmospheric');
    expect(document.querySelector('[data-ac-habitat-detail]')?.textContent).toBe(
      'Glass Window Strip 1/3',
    );
    expect(document.querySelectorAll('[data-ac-radar] li[data-ac-cue]').length).toBe(3);

    // Click 'Nature' filter button and verify aria-pressed + filtered radar list + polite status update.
    const natureBtn = document.querySelector<HTMLButtonElement>('[data-ac-filter="nature"]');
    expect(natureBtn).not.toBeNull();
    natureBtn?.click();
    expect(natureBtn?.getAttribute('aria-pressed')).toBe('true');
    expect(document.querySelector('[data-ac-filter="all"]')?.getAttribute('aria-pressed')).toBe(
      'false',
    );
    expect(document.querySelectorAll('[data-ac-radar] li[data-ac-cue]').length).toBe(1);
    expect(
      document.querySelector('[data-ac-radar] li[data-ac-category="nature"]')?.textContent,
    ).toContain('Glass Window Shimmer');

    const esc = new KeyboardEvent('keydown', { code: 'Escape', bubbles: true, cancelable: true });
    window.dispatchEvent(esc);
    expect(esc.defaultPrevented).toBe(true);
    expect(ctrl.open).toBe(false);

    // Clean View hides host and suppresses Alt+Shift+8.
    document.documentElement.classList.add('aw-clean');
    expect(window.getComputedStyle(host as HTMLElement).display).toBe('none');
    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        code: 'Digit8',
        altKey: true,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(ctrl.open).toBe(false);

    ctrl.stop();
    expect(document.querySelector('[data-flag="audio-compass"]')).toBeNull();
    expect(document.getElementById('aw-audio-compass-style')).toBeNull();
    expect(
      (window as unknown as Record<string, unknown>)[AUDIO_COMPASS_GLOBAL_KEY],
    ).toBeUndefined();
  });
});

import { afterEach, describe, expect, it } from 'vitest';
import type { App } from '../app.ts';
import { AUDIO_COMPASS_GLOBAL_KEY, attachAudioCompass } from './boot.ts';

afterEach(() => {
  document.documentElement.classList.remove('aw-clean');
});

describe('audio-compass — Chromium DOM, Alt+Shift+8, capture Escape & zero-overlap placement', () => {
  it('mounts accessible pill/drawer at top-right clear of Share & .aw-bottom-left, toggles via Alt+Shift+8 & Escape, and cleans up on stop()', () => {
    const app = {
      spec: { seed: 0x4242n, widthM: 1_000_000 },
      sim: { on: () => () => {} },
      readLiveView: () => ({ tick: 1, pos: { ts0: 0, s: 10, u: 0, h: 5 }, look: [0, 0] as const }),
      readCurrentView: () => ({
        pos: { ts0: 0, s: 10, u: 0, h: 5 },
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

    // Alt+Shift+8 opens drawer; capture-phase Escape closes it.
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

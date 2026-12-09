import { afterEach, describe, expect, it } from 'vitest';
import { attachA11ySettings } from '../a11y-settings/boot.ts';
import {
  A11Y_SETTINGS_CHANGE_EVENT,
  A11Y_SETTINGS_EVENT,
  A11Y_SETTINGS_READY_EVENT,
  A11Y_SETTINGS_STORAGE_KEY,
  DEFAULT_A11Y_PREFERENCES,
} from '../a11y-settings/mirror.ts';
import type { App } from '../app.ts';

describe('a11y-settings web runtime Chromium (#1364)', () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    try {
      window.localStorage.removeItem(A11Y_SETTINGS_STORAGE_KEY);
    } catch {
      // Ignore storage cleanup issues.
    }
    while (cleanups.length > 0) cleanups.pop()?.();
  });

  it('activates dormant panel contract, replays on READY, applies root tokens on CHANGE, and restores on stop', () => {
    const received: Array<{ active: boolean; uiScale?: number }> = [];
    const onSettings = (ev: Event) => {
      const detail = (ev as CustomEvent<{ active: boolean; preferences?: { uiScale?: number } }>)
        .detail;
      received.push({ active: detail.active, uiScale: detail.preferences?.uiScale });
    };
    document.addEventListener(A11Y_SETTINGS_EVENT, onSettings);
    cleanups.push(() => document.removeEventListener(A11Y_SETTINGS_EVENT, onSettings));

    window.localStorage.setItem(
      A11Y_SETTINGS_STORAGE_KEY,
      JSON.stringify({ uiScale: 1.35, captionScale: 1.4, softenFlashes: true }),
    );

    const ctrl = attachA11ySettings({ spec: { name: 'amber-reach' } } as unknown as App);
    cleanups.push(() => ctrl.stop());

    expect(received.at(-1)).toEqual({ active: true, uiScale: 1.35 });
    expect(document.documentElement.getAttribute('data-aw-soften-flashes')).toBe('true');
    expect(document.documentElement.style.getPropertyValue('--aw-caption-scale')).toBe('1.4');

    document.dispatchEvent(new CustomEvent(A11Y_SETTINGS_READY_EVENT));
    expect(received).toHaveLength(2);

    document.dispatchEvent(
      new CustomEvent(A11Y_SETTINGS_CHANGE_EVENT, {
        detail: { ...DEFAULT_A11Y_PREFERENCES, reducedMotion: true, captionScale: 1.6 },
      }),
    );
    expect(document.documentElement.getAttribute('data-aw-reduced-motion')).toBe('true');
    expect(document.documentElement.style.getPropertyValue('--aw-caption-scale')).toBe('1.6');

    ctrl.stop();
    expect(received.at(-1)).toEqual({ active: false, uiScale: undefined });
    expect(document.documentElement.hasAttribute('data-aw-reduced-motion')).toBe(false);
  });
});

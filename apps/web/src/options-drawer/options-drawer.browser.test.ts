// Real-Chromium DOM & localStorage tests for M3 Living Ring Options switches (#5582).
import { parseFlags } from '@arcward/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { App } from '../app.ts';
import { attachOptionsDrawer, type OptionsDrawerController } from './boot.ts';
import {
  LIVING_RING_OPTION_FLAGS,
  loadOptionsPreferences,
  OPTIONS_STORAGE_KEY,
  saveOptionsPreferences,
} from './preferences.ts';

function makeBrowserApp(flags: readonly string[], quality: 'high' | 'low' = 'high'): App {
  return {
    address: { ring: 'amber-hollow', overrides: {}, flags: [] },
    flags: [...flags],
    quality,
    qualityPreset: quality,
    onRingChange: () => () => undefined,
  } as unknown as App;
}

describe('options-drawer Living Ring browser behavior (#5582)', () => {
  const initialHref = window.location.href;
  let activeCtrl: OptionsDrawerController | undefined;

  beforeEach(() => {
    window.localStorage.removeItem(OPTIONS_STORAGE_KEY);
    window.history.replaceState(null, '', '/');
  });

  afterEach(() => {
    activeCtrl?.stop();
    activeCtrl = undefined;
    window.localStorage.removeItem(OPTIONS_STORAGE_KEY);
    window.history.replaceState(null, '', initialHref);
  });

  it('toggles fauna, season-look & caves-lighting off/on across reload in World & Visuals without enabling demoted extras', () => {
    window.history.replaceState(null, '', '/r/amber-hollow?flags=options-drawer');
    const navigations: string[] = [];

    activeCtrl = attachOptionsDrawer(
      makeBrowserApp(['options-drawer', ...LIVING_RING_OPTION_FLAGS]),
      {
        availableFlags: [],
        navigate: (url) => navigations.push(url),
      },
    );

    const trigger = document.querySelector<HTMLButtonElement>('.aw-opt-trigger');
    expect(trigger).not.toBeNull();
    trigger?.click();

    const worldTab = document.querySelector<HTMLButtonElement>(
      'button[data-category="world-visuals"]',
    );
    worldTab?.click();

    for (const flag of LIVING_RING_OPTION_FLAGS) {
      const btn = document.querySelector<HTMLButtonElement>(`button[data-option-toggle="${flag}"]`);
      expect(btn?.getAttribute('aria-pressed'), `initial:${flag}`).toBe('true');
    }
    for (const demoted of ['migration-flocks', 'terminator-weather', 'overview-plants']) {
      expect(document.querySelector(`button[data-option-toggle="${demoted}"]`)).toBeNull();
    }

    // Turn off `season-look` & `fauna`, confirm real localStorage persistence + Apply & Reload banner.
    document.querySelector<HTMLButtonElement>('button[data-option-toggle="fauna"]')?.click();
    document.querySelector<HTMLButtonElement>('button[data-option-toggle="season-look"]')?.click();
    expect(
      document
        .querySelector<HTMLButtonElement>('button[data-option-toggle="fauna"]')
        ?.getAttribute('aria-pressed'),
    ).toBe('false');
    expect(
      document
        .querySelector<HTMLButtonElement>('button[data-option-toggle="season-look"]')
        ?.getAttribute('aria-pressed'),
    ).toBe('false');

    const persistedOff = loadOptionsPreferences(window.localStorage);
    expect(persistedOff.flagOverrides.fauna).toBe(false);
    expect(persistedOff.flagOverrides['season-look']).toBe(false);

    const reloadBtn = document.querySelector<HTMLButtonElement>('button[data-role="apply-reload"]');
    expect(reloadBtn?.textContent).toBe('Apply & Reload (2)');
    reloadBtn?.click();
    expect(navigations).toHaveLength(1);
    const reloadedSearch = new URL(navigations[0] ?? '', window.location.origin).search;
    const reloadedFlags = parseFlags(reloadedSearch);
    expect(reloadedFlags.has('no-fauna')).toBe(true);
    expect(reloadedFlags.has('no-season-look')).toBe(true);
    expect(reloadedFlags.has('caves-lighting')).toBe(true);

    // Simulate page reload onto the generated URL and re-enable `fauna`.
    activeCtrl.stop();
    window.history.replaceState(null, '', `/r/amber-hollow${reloadedSearch}`);
    activeCtrl = attachOptionsDrawer(
      makeBrowserApp(['options-drawer', 'caves-lighting', 'weather-coupled', 'weather-precip']),
      {
        availableFlags: [],
        navigate: (url) => navigations.push(url),
      },
    );
    document.querySelector<HTMLButtonElement>('.aw-opt-trigger')?.click();
    expect(
      document
        .querySelector<HTMLButtonElement>('button[data-option-toggle="fauna"]')
        ?.getAttribute('aria-pressed'),
    ).toBe('false');
    expect(
      document
        .querySelector<HTMLButtonElement>('button[data-option-toggle="caves-lighting"]')
        ?.getAttribute('aria-pressed'),
    ).toBe('true');

    document.querySelector<HTMLButtonElement>('button[data-option-toggle="fauna"]')?.click();
    document.querySelector<HTMLButtonElement>('button[data-role="apply-reload"]')?.click();
    const reenabledFlags = parseFlags(new URL(navigations[1] ?? '', window.location.origin).search);
    expect(reenabledFlags.has('fauna')).toBe(true);
    expect(reenabledFlags.has('no-fauna')).toBe(false);
    expect(reenabledFlags.has('no-season-look')).toBe(true);
  });

  it('honors explicit URL overrides, umbrella no-living-ring opt-out, and ?q=low skip in Chromium DOM', () => {
    saveOptionsPreferences(
      {
        version: 1,
        flagOverrides: {
          fauna: true,
          'season-look': false,
          'caves-lighting': true,
          'weather-coupled': true,
          'weather-precip': true,
        },
        audioMuted: false,
        fovDeg: 80,
      },
      window.localStorage,
    );

    // 1. Umbrella `?flags=no-living-ring` disables all 5 unless explicitly requested (`season-look`).
    window.history.replaceState(
      null,
      '',
      '/r/amber-hollow?flags=options-drawer,no-living-ring,season-look',
    );
    activeCtrl = attachOptionsDrawer(makeBrowserApp(['options-drawer', 'season-look']), {
      availableFlags: [],
    });
    document.querySelector<HTMLButtonElement>('.aw-opt-trigger')?.click();
    expect(
      document
        .querySelector<HTMLButtonElement>('button[data-option-toggle="season-look"]')
        ?.getAttribute('aria-pressed'),
    ).toBe('true');
    for (const flag of ['fauna', 'caves-lighting', 'weather-coupled', 'weather-precip']) {
      expect(
        document
          .querySelector<HTMLButtonElement>(`button[data-option-toggle="${flag}"]`)
          ?.getAttribute('aria-pressed'),
        `umbrella:${flag}`,
      ).toBe('false');
    }
    activeCtrl.stop();

    // 2. `?q=low` keeps all 5 Living Ring switches Off despite stored true overrides and preserves `?q=low` on reload.
    const lowNavs: string[] = [];
    window.history.replaceState(null, '', '/r/amber-hollow?q=low&flags=options-drawer');
    activeCtrl = attachOptionsDrawer(makeBrowserApp(['options-drawer', 'render-shadows'], 'low'), {
      availableFlags: [],
      navigate: (url) => lowNavs.push(url),
    });
    document.querySelector<HTMLButtonElement>('.aw-opt-trigger')?.click();
    for (const flag of LIVING_RING_OPTION_FLAGS) {
      expect(
        document
          .querySelector<HTMLButtonElement>(`button[data-option-toggle="${flag}"]`)
          ?.getAttribute('aria-pressed'),
        `low:${flag}`,
      ).toBe('false');
    }
    document
      .querySelector<HTMLButtonElement>('button[data-option-toggle="render-shadows"]')
      ?.click();
    document.querySelector<HTMLButtonElement>('button[data-role="apply-reload"]')?.click();
    expect(lowNavs).toHaveLength(1);
    const lowUrl = new URL(lowNavs[0] ?? '', window.location.origin);
    expect(lowUrl.searchParams.get('q')).toBe('low');
    const lowFlags = parseFlags(lowUrl.search);
    expect(lowFlags.has('no-render-shadows')).toBe(true);
    for (const flag of LIVING_RING_OPTION_FLAGS) {
      expect(lowFlags.has(flag), `low-leak:${flag}`).toBe(false);
    }
  });
});

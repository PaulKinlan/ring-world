// Real-Chromium DOM & localStorage tests for M3 Living Ring Options switches (#5582).
import { parseFlags } from '@arcward/core';
import { discoverPanels, mountUi, type UiHandle } from '@arcward/ui';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import type { App } from '../app.ts';
import { ensureHudLadderStyle } from '../hud/z-ladder.ts';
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

  it('shows non-hover guidance, returns reduced options to auto, and avoids overlap on desktop and phone (#5982)', () => {
    const navigations: string[] = [];
    window.history.replaceState(null, '', '/r/amber-hollow?flags=options-drawer');
    saveOptionsPreferences(
      {
        version: 1,
        flagOverrides: { 'weather-coupled': false },
        audioMuted: true,
        fovDeg: 95,
        lifeDensity: 'minimal',
      },
      window.localStorage,
    );
    activeCtrl = attachOptionsDrawer(
      makeBrowserApp(['options-drawer', ...LIVING_RING_OPTION_FLAGS, 'render-shadows']),
      {
        availableFlags: [],
        navigate: (url) => navigations.push(url),
      },
    );

    document.querySelector<HTMLButtonElement>('.aw-opt-trigger')?.click();
    const dialog = document.querySelector<HTMLDialogElement>('#aw-options-drawer-dialog');
    expect(dialog?.open).toBe(true);

    // 7-area Cost Guide + non-hover consequence & aria-describedby are mounted without hovering.
    expect(document.querySelectorAll('[data-guide-area]').length).toBe(7);
    const cavesToggle = document.querySelector<HTMLButtonElement>(
      'button[data-option-toggle="caves-lighting"]',
    );
    const describedBy = cavesToggle?.getAttribute('aria-describedby') ?? '';
    expect(describedBy).toContain('aw-opt-cons-caves-lighting');
    expect(document.getElementById('aw-opt-cons-caves-lighting')?.textContent).toContain(
      'starwell shafts',
    );

    // Reduce caves-lighting, reload, then return ONLY caves-lighting to automatic (`Use Auto`).
    cavesToggle?.click();
    document.querySelector<HTMLButtonElement>('button[data-role="apply-reload"]')?.click();
    expect(navigations).toHaveLength(1);
    const firstReloadSearch = new URL(navigations[0] ?? '', window.location.origin).search;
    expect(parseFlags(firstReloadSearch).has('no-caves-lighting')).toBe(true);
    expect(parseFlags(firstReloadSearch).has('no-weather-coupled')).toBe(true);

    activeCtrl.stop();
    window.history.replaceState(null, '', `/r/amber-hollow${firstReloadSearch}`);
    activeCtrl = attachOptionsDrawer(
      makeBrowserApp([
        'options-drawer',
        'fauna',
        'weather-precip',
        'season-look',
        'render-shadows',
      ]),
      {
        availableFlags: [],
        navigate: (url) => navigations.push(url),
      },
    );
    document.querySelector<HTMLButtonElement>('.aw-opt-trigger')?.click();

    const cavesAuto = document.querySelector<HTMLButtonElement>(
      'button[data-option-auto="caves-lighting"]',
    );
    expect(cavesAuto).not.toBeNull();
    // Verify help text & buttons have non-zero bounding boxes and do not obscure/overlap each other.
    const cavesToggle2 = document.querySelector<HTMLButtonElement>(
      'button[data-option-toggle="caves-lighting"]',
    );
    const toggleRect = cavesToggle2?.getBoundingClientRect();
    const autoRect = cavesAuto?.getBoundingClientRect();
    const consRect = document.getElementById('aw-opt-cons-caves-lighting')?.getBoundingClientRect();
    expect(toggleRect?.width).toBeGreaterThan(0);
    expect(autoRect?.width).toBeGreaterThan(0);
    expect(consRect?.height).toBeGreaterThan(0);
    if (toggleRect && autoRect) {
      const disjoint =
        toggleRect.right <= autoRect.left + 1 ||
        autoRect.right <= toggleRect.left + 1 ||
        toggleRect.bottom <= autoRect.top + 1 ||
        autoRect.bottom <= toggleRect.top + 1;
      expect(disjoint).toBe(true);
    }
    if (toggleRect && consRect) {
      const helpClear =
        consRect.right <= toggleRect.left + 1 ||
        toggleRect.right <= consRect.left + 1 ||
        consRect.bottom <= toggleRect.top + 1 ||
        toggleRect.bottom <= consRect.top + 1;
      expect(helpClear).toBe(true);
    }

    cavesAuto?.click();
    document.querySelector<HTMLButtonElement>('button[data-role="apply-reload"]')?.click();
    const secondFlags = parseFlags(new URL(navigations[1] ?? '', window.location.origin).search);
    expect(secondFlags.has('no-caves-lighting')).toBe(false);
    expect(secondFlags.has('no-weather-coupled')).toBe(true);
    const saved = loadOptionsPreferences(window.localStorage);
    expect(saved.audioMuted).toBe(true);
    expect(saved.fovDeg).toBe(95);
    expect(saved.lifeDensity).toBe('minimal');
  });

  it('keeps the drawer trigger clear of HUD panels on desktop and narrow windows (#6030, #6823)', async () => {
    const cleanups: Array<() => void> = [];

    const mountProductionUi = (): (() => void) => {
      const uiRoot = document.createElement('div');
      uiRoot.id = 'arcward-ui';
      uiRoot.style.cssText = 'position:fixed;inset:0;pointer-events:none';
      const releaseLadder = ensureHudLadderStyle(document);
      document.body.append(uiRoot);
      const radiusM = (65_536 * 256) / (Math.PI * 2);
      const uiHandle: UiHandle = mountUi(
        uiRoot,
        {
          presets: [{ id: 'great', name: 'Great' }],
          dev: false,
          initial: {
            ring: {
              name: 'amber-hollow',
              ringClass: 'great',
              radiusM,
              circumferenceM: 65_536 * 256,
              widthM: 80_000,
              dayLengthS: 1_440,
              gravityG: 1,
            },
            address: { ring: 'amber-hollow', overrides: {}, flags: ['options-drawer'] },
            dayFraction: 0.38,
            timeScale: 1,
            mode: 'walk',
            survey: null,
          },
          setTimeScale: () => undefined,
          setTimeOfDay: () => undefined,
          setMode: () => undefined,
        },
        { panels: discoverPanels() },
      );
      const cleanup = () => {
        uiHandle.destroy();
        releaseLadder();
        uiRoot.remove();
      };
      cleanups.push(cleanup);
      return cleanup;
    };

    try {
      for (const [w, h] of [
        [1280, 800],
        [390, 844],
        [560, 844],
        [640, 844],
      ] as const) {
        await page.viewport(w, h);
        const teardownUi = mountProductionUi();
        window.history.replaceState(
          null,
          '',
          '/r/amber-hollow?class=great&t=0.38&flags=options-drawer',
        );
        activeCtrl = attachOptionsDrawer(makeBrowserApp(['options-drawer']), {
          availableFlags: [],
        });

        const basePanel = document.querySelector<HTMLElement>('#arcward-ui .aw-panel.aw-p-options');
        expect(basePanel?.hidden).toBe(true);
        expect(basePanel ? getComputedStyle(basePanel).display : '').toBe('none');

        const drawerTrigger = document.querySelector<HTMLButtonElement>(
          'button.aw-opt-trigger[aria-controls="aw-options-drawer-dialog"]',
        );
        expect(drawerTrigger).not.toBeNull();
        const rect = drawerTrigger?.getBoundingClientRect();
        expect(rect && rect.width > 0 && rect.height > 0).toBe(true);
        if (rect && drawerTrigger) {
          const cx = rect.left + rect.width * 0.5;
          const cy = rect.top + rect.height * 0.5;
          expect(document.elementFromPoint(cx, cy)).toBe(drawerTrigger);
          if (w <= 640) {
            expect(document.elementFromPoint(rect.left + 4, cy)).toBe(drawerTrigger);
            expect(document.elementFromPoint(rect.right - 4, cy)).toBe(drawerTrigger);
            const share = document
              .querySelector('#arcward-ui .aw-p-share')
              ?.getBoundingClientRect();
            expect(share?.top).toBeGreaterThanOrEqual(rect.bottom);
          }
          drawerTrigger.click();
          const dialog = document.querySelector<HTMLDialogElement>('#aw-options-drawer-dialog');
          expect(dialog?.open).toBe(true);
        }

        activeCtrl.stop();
        activeCtrl = undefined;
        expect(basePanel?.hidden).toBe(false);
        teardownUi();
      }

      // Also guard late `#arcward-ui` mount after `attachOptionsDrawer` is already running.
      await page.viewport(1280, 800);
      window.history.replaceState(
        null,
        '',
        '/r/amber-hollow?class=great&t=0.38&flags=options-drawer',
      );
      activeCtrl = attachOptionsDrawer(makeBrowserApp(['options-drawer']), {
        availableFlags: [],
      });
      mountProductionUi();
      await new Promise((r) => setTimeout(r, 0));

      const lateBasePanel = document.querySelector<HTMLElement>(
        '#arcward-ui .aw-panel.aw-p-options',
      );
      expect(lateBasePanel?.hidden).toBe(true);
      const lateTrigger = document.querySelector<HTMLButtonElement>(
        'button.aw-opt-trigger[aria-controls="aw-options-drawer-dialog"]',
      );
      const lateRect = lateTrigger?.getBoundingClientRect();
      if (lateRect && lateTrigger) {
        expect(
          document.elementFromPoint(
            lateRect.left + lateRect.width * 0.5,
            lateRect.top + lateRect.height * 0.5,
          ),
        ).toBe(lateTrigger);
      }
    } finally {
      activeCtrl?.stop();
      activeCtrl = undefined;
      while (cleanups.length > 0) cleanups.pop()?.();
    }
  });
});

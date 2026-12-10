// Real Chromium 1440x900 browser verification for M3/M5 Underground Caves & Starwells
// Bridge v3 (`apps/web/src/caves-lighting/**`, #5265).
import type { RingPos, RingSpec } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import { discoverPanels, type PanelContext, type UiApi } from '@arcward/ui';
import { afterEach, describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import type { App, AppRingUpdate } from '../app.ts';
import { attachCavesLightingBoot, CAVES_V3_STYLE_ID } from './boot.ts';

function rectsOverlap(a: DOMRect, b: DOMRect): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

describe('M3/M5 Caves & Starwells Bridge v3 Chromium 1440x900 Verification (#5265)', () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) {
      cleanups.pop()?.();
    }
    document.documentElement.classList.remove('aw-clean');
    document.body.classList.remove('aw-clean');
  });

  it('mounts compact in-panel mineralogy/Option-B strip with 0 px overlap, zero extra floating pills, glass-bay exclusion, Clean View & capture Escape', async () => {
    await page.viewport(1440, 900);

    const uiRoot = document.createElement('div');
    uiRoot.className = 'aw-ui';
    const host = document.createElement('section');
    host.className = 'aw-panel aw-p-caves-hud';
    host.hidden = true;
    uiRoot.appendChild(host);
    document.body.appendChild(uiRoot);
    cleanups.push(() => uiRoot.remove());

    const cavesPanel = discoverPanels().find((p) => p.id === 'caves-hud');
    expect(cavesPanel).toBeDefined();
    const mounted = cavesPanel?.mount({ el: host, api: {} as UiApi } as unknown as PanelContext);
    cleanups.push(() => mounted?.destroy?.());

    const base = ringSpecFromName('island-three').spec;
    const { bands: _omit, ...withoutBands } = base;
    const oneillDefaulted: RingSpec = {
      ...withoutBands,
      ends: 'caps',
      circumferenceM: 20_480,
      radiusM: 3_259,
      widthM: 32_000,
      generator: 'oneill-banded-v1',
    };

    const glassAbsS = oneillDefaulted.circumferenceM * (0.72 / 3);
    let pos: RingPos = {
      ts0: Math.floor(glassAbsS / 64),
      s: glassAbsS % 64,
      u: 80,
      h: 12,
    };
    let spec = oneillDefaulted;
    const ringCallbacks: Array<(next: AppRingUpdate) => void> = [];

    const app = {
      get spec() {
        return spec;
      },
      readLiveView: () => ({ pos, look: [0, 0] as [number, number], tick: 1 }),
      readCurrentView: () => ({
        pos,
        look: [0, 0] as [number, number],
        mode: 'walk' as const,
        timeS: 10,
        fov: 1,
        groundH: 12,
        underwater: false,
        inCave: false,
      }),
      onRingChange: (fn: (next: AppRingUpdate) => void) => {
        ringCallbacks.push(fn);
        return () => {
          const i = ringCallbacks.indexOf(fn);
          if (i >= 0) ringCallbacks.splice(i, 1);
        };
      },
    } as unknown as App;

    const boot = attachCavesLightingBoot(app, {
      doc: document,
      win: window,
      intervalMs: 0,
      getGroundHeightM: () => 12,
      entrancesOverride: [],
    });
    cleanups.push(() => boot.stop());

    // Zero floating pills & zero v3 strip nodes while HUD is dormant on the surface
    expect(host.hidden).toBe(true);
    expect(document.querySelectorAll('.aw-ch-v3-mineral').length).toBe(0);
    expect(document.getElementById(CAVES_V3_STYLE_ID)).not.toBeNull();

    // Toggle manual headlamp via Shift+C -> opens caves HUD + lazy in-panel mineralogy strip
    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        code: 'KeyC',
        key: 'C',
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(host.hidden).toBe(false);
    expect(boot.getSnapshot().headlampMode).toBe('on');

    const strip = host.querySelector<HTMLDivElement>('.aw-ch-v3-mineral');
    expect(strip).not.toBeNull();
    expect(strip?.hidden).toBe(false);
    expect(strip?.getAttribute('data-glass-blocked')).toBe('true');
    expect(strip?.textContent).toContain('Land-Strip Undercroft');
    expect(strip?.textContent).toContain('Glass Bay Protected (3L+3W)');

    // Verify 0 px overlap inside .aw-panel.aw-p-caves-hud at 1440x900
    const actionsEl = host.querySelector<HTMLElement>('.aw-ch-actions');
    expect(actionsEl).not.toBeNull();
    if (strip && actionsEl) {
      const stripRect = strip.getBoundingClientRect();
      const actionsRect = actionsEl.getBoundingClientRect();
      const hostRect = host.getBoundingClientRect();
      expect(stripRect.width).toBeGreaterThan(120);
      expect(stripRect.height).toBeGreaterThan(20);
      expect(rectsOverlap(stripRect, actionsRect)).toBe(false);
      expect(stripRect.left).toBeGreaterThanOrEqual(hostRect.left);
      expect(stripRect.right).toBeLessThanOrEqual(hostRect.right + 1);
    }

    // Lamp placement blocked over glass bay; allowed on solid Land Strip 1
    expect(boot.placeLampAtPlayer()).toBe(false);
    const landAbsS = oneillDefaulted.circumferenceM * (0.25 / 3);
    pos = { ts0: Math.floor(landAbsS / 64), s: landAbsS % 64, u: 80, h: 12 };
    boot.sampleNow();
    expect(strip?.getAttribute('data-glass-blocked')).toBe('false');
    expect(strip?.textContent).toContain('Land Strip 1/3 Undercroft');
    expect(boot.placeLampAtPlayer()).toBe(true);

    // Clean View body.aw-clean hides the panel & strip
    document.body.classList.add('aw-clean');
    expect(getComputedStyle(host).display).toBe('none');
    if (strip) expect(getComputedStyle(strip).display).toBe('none');
    document.body.classList.remove('aw-clean');

    // Foreign modal <dialog open> blocks Escape from dismissing manual headlamp HUD
    const foreignModal = document.createElement('dialog');
    foreignModal.setAttribute('open', '');
    document.body.appendChild(foreignModal);
    cleanups.push(() => foreignModal.remove());
    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        code: 'Escape',
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(boot.getSnapshot().headlampMode).toBe('on');
    foreignModal.remove();

    // Clean capture-phase Escape resets manual headlamp override -> hides surface HUD
    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        code: 'Escape',
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(boot.getSnapshot().headlampMode).toBe('auto');
    expect(host.hidden).toBe(true);

    // Ring swap to obsidian-steppes-v1 updates mineralogy cleanly to ember-tube
    const obsidianSpec: RingSpec = {
      ...ringSpecFromName('amber-reach').spec,
      generator: 'obsidian-steppes-v1',
    };
    spec = obsidianSpec;
    for (const fn of ringCallbacks) {
      fn({
        spec: obsidianSpec,
        address: { name: obsidianSpec.name } as unknown as AppRingUpdate['address'],
        spawn: { ts0: 0, s: 0, u: 0, h: 12 },
        look: [0, 0],
        timeS: 10,
        mode: 'walk',
        fromClass: 'bishop',
        toClass: 'bishop',
        keepView: false,
      });
    }
    expect(boot.getMineralogy().caveTheme).toBe('ember-tube');
    expect(boot.getHabitatInfo().optionBPairs).toBe(0);

    // Clean stop removes strip and ref-counted stylesheet
    boot.stop();
    expect(document.getElementById(CAVES_V3_STYLE_ID)).toBeNull();
    expect(document.querySelectorAll('.aw-ch-v3-mineral').length).toBe(0);
  });
});

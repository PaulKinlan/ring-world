// Real Chromium 1440x900 browser verification for M5 Modular Shelter Building v3
// (`apps/web/src/building/**`, #5185).
import type { RingPos, RingSpec } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import { mountBuildingPanel } from '@arcward/ui';
import { afterEach, describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import type { App, AppRingUpdate } from '../app.ts';
import { attachBuildingBridge, BUILDING_HOWTO_HINT, BUILDING_V3_STYLE_ID } from './boot.ts';
import { BUILDING_ENCLOSURE_EVENT, type BuildingEnclosureDetail } from './enclosure.ts';
import type { BuildingStore } from './store.ts';

function rectsOverlap(a: DOMRect, b: DOMRect): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

function makeMemoryStore(): BuildingStore {
  const data = new Map<string, ReturnType<BuildingStore['load']>>();
  return {
    load(key) {
      return data.get(key) ?? { version: 1, ringKey: key, parts: [] };
    },
    save(rec) {
      data.set(rec.ringKey, { ...rec, parts: [...rec.parts] });
    },
  };
}

function makeBrowserApp(initialSpec: RingSpec, initialPos: RingPos) {
  let spec = initialSpec;
  let pos = initialPos;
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
      timeS: 20,
      fov: 1.0,
      groundH: 10,
      underwater: false,
      inCave: false,
    }),
    onRingChange: (fn: (next: AppRingUpdate) => void) => {
      ringCallbacks.push(fn);
      return () => {
        const idx = ringCallbacks.indexOf(fn);
        if (idx >= 0) ringCallbacks.splice(idx, 1);
      };
    },
  } as unknown as App;

  return {
    app,
    setPos(next: RingPos) {
      pos = next;
    },
    swapRing(nextSpec: RingSpec) {
      spec = nextSpec;
      for (const fn of ringCallbacks) {
        fn({
          spec: nextSpec,
          address: { name: nextSpec.name } as unknown as AppRingUpdate['address'],
          spawn: { ts0: 0, s: 0, u: 0, h: 12 },
          look: [0, 0],
          timeS: 20,
          mode: 'walk',
          fromClass: 'bishop',
          toClass: 'bishop',
          keepView: false,
        });
      }
    },
  };
}

describe('M5 Modular Shelter Building v3 Chromium 1440x900 Verification (#5185)', () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) {
      cleanups.pop()?.();
    }
    document.documentElement.classList.remove('aw-clean');
    document.body.classList.remove('aw-clean');
  });

  it('mounts in-panel biome/Option-B hint with 0 px overlap, blocks glass-bay placement, preserves arcward:building-enclosure, and honors Clean View + Escape', async () => {
    await page.viewport(1440, 900);

    const uiRoot = document.createElement('div');
    uiRoot.className = 'aw-ui';
    const host = document.createElement('section');
    host.className = 'aw-panel aw-p-building';
    uiRoot.appendChild(host);
    document.body.appendChild(uiRoot);
    cleanups.push(() => uiRoot.remove());

    const panelHandle = mountBuildingPanel(host);
    cleanups.push(() => panelHandle.destroy?.());

    // Defaulted O'Neill Option B cylinder (omitted bands -> 3L+3W)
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

    // Multi-tile ts0 > 0 glass window position on Strip 1
    const glassAbsS = oneillDefaulted.circumferenceM * (0.72 / 3);
    const glassPos: RingPos = {
      ts0: Math.floor(glassAbsS / 64),
      s: glassAbsS % 64,
      u: 100,
      h: -8,
    };

    const enclosures: BuildingEnclosureDetail[] = [];
    const onEnc = (ev: Event) => {
      enclosures.push((ev as CustomEvent<BuildingEnclosureDetail>).detail);
    };
    document.addEventListener(BUILDING_ENCLOSURE_EVENT, onEnc);
    cleanups.push(() => document.removeEventListener(BUILDING_ENCLOSURE_EVENT, onEnc));

    const harness = makeBrowserApp(oneillDefaulted, glassPos);
    const ctrl = attachBuildingBridge(harness.app, {
      doc: document,
      win: window,
      store: makeMemoryStore(),
      enableAudio: false,
      storage: null,
    });
    cleanups.push(() => ctrl.stop());

    // Zero floating pills & zero hint DOM nodes while panel is closed
    expect(document.querySelectorAll('.aw-bld-v3-hint').length).toBe(0);
    expect(document.getElementById(BUILDING_V3_STYLE_ID)).not.toBeNull();

    // Open building panel via Shift+B
    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        code: 'KeyB',
        key: 'B',
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(ctrl.panelOpen).toBe(true);

    const hint = host.querySelector<HTMLDivElement>('.aw-bld-v3-hint');
    expect(hint).not.toBeNull();
    expect(hint?.hidden).toBe(false);
    expect(hint?.getAttribute('data-glass-blocked')).toBe('true');
    expect(hint?.textContent).toContain("O'Neill Banded Cylinder");
    expect(hint?.textContent).toContain('Glass Bay Protected (3L+3W)');

    // Inline 1-line "How to build" onboarding hint + preset & undo buttons (zero extra floating pills!)
    const howtoEl = host.querySelector<HTMLDivElement>('[data-building-howto="true"]');
    const presetBtn = host.querySelector<HTMLButtonElement>('[data-building-preset-btn="true"]');
    const undoBtn = host.querySelector<HTMLButtonElement>('[data-building-undo-btn="true"]');
    expect(howtoEl?.textContent).toBe(BUILDING_HOWTO_HINT);
    expect(presetBtn?.textContent).toContain('Hearth Beacon');
    expect(undoBtn?.disabled).toBe(true);
    expect(document.querySelectorAll('.aw-bld-v3-hint').length).toBe(1);

    // Verify 0 px overlap inside .aw-panel.aw-p-building at 1440x900
    const controlsEl = host.querySelector<HTMLElement>('.aw-bld-controls');
    expect(controlsEl).not.toBeNull();
    if (hint && controlsEl) {
      const hintRect = hint.getBoundingClientRect();
      const ctrlRect = controlsEl.getBoundingClientRect();
      const panelRect = host.getBoundingClientRect();
      expect(hintRect.width).toBeGreaterThan(150);
      expect(hintRect.height).toBeGreaterThan(24);
      expect(rectsOverlap(hintRect, ctrlRect)).toBe(false);
      expect(hintRect.left).toBeGreaterThanOrEqual(panelRect.left);
      expect(hintRect.right).toBeLessThanOrEqual(panelRect.right + 1);
    }

    // Clicking Biome Preset selects the curated biome part cleanly
    presetBtn?.click();
    expect(presetBtn?.getAttribute('aria-pressed')).toBe('true');

    // Placement on defaulted Option B glass bay is blocked and emits live arcward:building-enclosure
    expect(ctrl.placePartAt('stone-wall', glassPos, 0)).toBe(false);
    expect(enclosures.at(-1)?.onOptionBWindow).toBe(true);

    // Move onto Land Strip 1, test keyboard R rotate + B place + Ctrl+Z undo + stone-wall placement
    const landAbsS = oneillDefaulted.circumferenceM * (0.25 / 3);
    const landPos: RingPos = {
      ts0: Math.floor(landAbsS / 64),
      s: landAbsS % 64,
      u: 100,
      h: 12,
    };
    harness.setPos(landPos);
    window.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'KeyR', key: 'r', bubbles: true, cancelable: true }),
    );
    window.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'KeyB', key: 'b', bubbles: true, cancelable: true }),
    );
    expect(ctrl.getState().count).toBe(1);
    expect(undoBtn?.disabled).toBe(false);
    expect(undoBtn?.textContent).toBe('Undo (1)');
    undoBtn?.click();
    expect(ctrl.getState().count).toBe(0);
    expect(undoBtn?.disabled).toBe(true);

    expect(ctrl.placePartAt('stone-wall', landPos, 0)).toBe(true);
    expect(hint?.getAttribute('data-glass-blocked')).toBe('false');
    expect(hint?.textContent).toContain('Land Strip 1/3 Anchored');
    expect(enclosures.at(-1)?.onOptionBWindow).toBe(false);
    expect(enclosures.at(-1)?.wallCount).toBe(1);

    // Clean View body.aw-clean hides the panel & hint cleanly
    document.body.classList.add('aw-clean');
    if (hint) {
      expect(getComputedStyle(hint).display).toBe('none');
    }
    document.body.classList.remove('aw-clean');

    // Foreign open modal dialog prevents Escape from closing building underneath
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
    expect(ctrl.panelOpen).toBe(true);
    foreignModal.remove();

    // Clean capture-phase Escape closes building panel
    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        code: 'Escape',
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(ctrl.panelOpen).toBe(false);

    // Ring swap to bioluminescent-fjords-v1 updates biome hint cleanly
    const fjordsSpec: RingSpec = {
      ...ringSpecFromName('amber-reach').spec,
      generator: 'bioluminescent-fjords-v1',
    };
    harness.swapRing(fjordsSpec);
    expect(ctrl.getBiomeHint().biomeName).toBe('Bioluminescent Fjords');
    expect(ctrl.getStripInfo().optionBPairs).toBe(0);

    // Clean stop removes hint and ref-counted stylesheet
    ctrl.stop();
    expect(document.getElementById(BUILDING_V3_STYLE_ID)).toBeNull();
    expect(document.querySelectorAll('.aw-bld-v3-hint').length).toBe(0);
  });

  it('clamps Builder Kit panel & inline onboarding strip strictly on-screen at mobile 390x844 with 0 px overlap', async () => {
    await page.viewport(390, 844);

    const uiRoot = document.createElement('div');
    uiRoot.className = 'aw-ui';
    uiRoot.style.position = 'fixed';
    uiRoot.style.left = '12px';
    uiRoot.style.bottom = '12px';
    const host = document.createElement('section');
    host.className = 'aw-panel aw-p-building';
    uiRoot.appendChild(host);
    document.body.appendChild(uiRoot);
    cleanups.push(() => uiRoot.remove());

    const panelHandle = mountBuildingPanel(host);
    cleanups.push(() => panelHandle.destroy?.());

    const spec: RingSpec = {
      ...ringSpecFromName('amber-reach').spec,
      generator: 'bioluminescent-fjords-v1',
    };
    const harness = makeBrowserApp(spec, { ts0: 0, s: 12, u: 4, h: 10 });
    const ctrl = attachBuildingBridge(harness.app, {
      doc: document,
      win: window,
      store: makeMemoryStore(),
      enableAudio: false,
      storage: null,
    });
    cleanups.push(() => ctrl.stop());

    ctrl.setPanelOpen(true);

    const panelRect = host.getBoundingClientRect();
    const hintEl = host.querySelector<HTMLDivElement>('.aw-bld-v3-hint');
    const controlsEl = host.querySelector<HTMLElement>('.aw-bld-controls');
    expect(hintEl).not.toBeNull();
    expect(controlsEl).not.toBeNull();
    expect(panelRect.left).toBeGreaterThanOrEqual(0);
    expect(panelRect.right).toBeLessThanOrEqual(390);
    expect(panelRect.bottom).toBeLessThanOrEqual(844);
    expect(host.scrollWidth).toBeLessThanOrEqual(host.clientWidth + 1);
    if (hintEl && controlsEl) {
      const hintRect = hintEl.getBoundingClientRect();
      const ctrlRect = controlsEl.getBoundingClientRect();
      expect(hintRect.right).toBeLessThanOrEqual(390);
      expect(rectsOverlap(hintRect, ctrlRect)).toBe(false);
      const presetBtn = hintEl.querySelector<HTMLButtonElement>('.aw-bld-v4-preset');
      if (presetBtn) {
        expect(presetBtn.getBoundingClientRect().height).toBeGreaterThanOrEqual(43.5);
      }
    }
  });
});

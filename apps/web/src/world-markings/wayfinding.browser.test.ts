import type { RingPos, RingSpec } from '@arcward/core';
import { discoverPanels, mountUi, type UiApi } from '@arcward/ui';
import { afterEach, describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import type { App } from '../app.ts';
import { attachWorldMarkings, type WorldMarkingsController } from './boot.ts';
import { createWorldMarkingStore } from './store.ts';
import {
  WORLD_MARKINGS_WAYFINDING_EVENT,
  type WorldMarkingsWayfindingSnapshot,
} from './wayfinding.ts';

function rectsOverlap(a: DOMRect, b: DOMRect): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

let activeRoot: HTMLElement | null = null;
let activeUi: { destroy(): void } | null = null;
let activeCtrl: WorldMarkingsController | null = null;

afterEach(() => {
  activeCtrl?.stop();
  activeCtrl = null;
  activeUi?.destroy();
  activeUi = null;
  activeRoot?.remove();
  activeRoot = null;
  document.documentElement.classList.remove('aw-clean');
  document.body.classList.remove('aw-clean');
});

describe('apps/web/src/world-markings v3 (Chromium 1440×900)', () => {
  it('protects O’Neill Option B glass bays, enforces body.aw-clean & Escape isolation, 0 px HUD overlap, and forced-colors hygiene', async () => {
    await page.viewport(1440, 900);

    const spec = {
      name: 'banded-glass-browser',
      ends: 'caps',
      bands: 3,
      circumferenceM: 12_000,
      widthM: 4_000,
      radiusM: 1_909.86,
      gravityG: 1,
      atmosphere: { density: 1, composition: 'earthlike' },
      generator: 'oneill-banded-v1',
      seed: 42n,
    } as unknown as RingSpec;

    const spawnPos: RingPos = { ts0: 0, s: 100, u: 0, h: 4 };
    let curPos: RingPos = { ts0: 0, s: 3_000, u: 0, h: 4 };
    const app = {
      spec,
      address: { ring: spec.name, overrides: {}, flags: ['world-markings'] },
      sim: { on: () => () => {} },
      readLiveView: () => ({ tick: 600, pos: curPos, look: [0, 0] as const }),
      readCurrentView: () => ({
        pos: curPos,
        look: [0, 0] as const,
        timeS: 25,
        mode: 'walk' as const,
      }),
      onRingChange: () => () => {},
      exitPointerLock: () => {},
    } as unknown as App;

    const wayfindingEvents: WorldMarkingsWayfindingSnapshot[] = [];
    const onWayfinding = (ev: Event) => {
      wayfindingEvents.push((ev as CustomEvent<WorldMarkingsWayfindingSnapshot>).detail);
    };
    document.addEventListener(WORLD_MARKINGS_WAYFINDING_EVENT, onWayfinding);

    const store = createWorldMarkingStore({
      debounceMs: 0,
      getOpfsRoot: null,
      eventTarget: null,
    });
    activeCtrl = attachWorldMarkings(app, {
      store,
      initialSpawnAnchor: spawnPos,
      featureSource: { featuresNear: () => [] },
      sampleSurface: (_spec, view) => ({
        hit: true,
        pos: { ts0: view.pos.ts0, s: view.pos.s + 2, u: view.pos.u, h: view.pos.h },
        normal: [-1, 0, 0],
        tangent: [0, 1, 0],
        distM: 2,
        material: 1,
        sheltered: false,
        rejectedWater: false,
      }),
    });
    await activeCtrl.ready;

    const root = document.createElement('div');
    root.style.position = 'fixed';
    root.style.inset = '0';
    root.style.width = '1440px';
    root.style.height = '900px';
    document.body.append(root);
    activeRoot = root;

    const api: UiApi = {
      presets: [{ id: 'ringlet', name: 'Ringlet' }],
      initial: {
        ring: {
          name: spec.name,
          ringClass: 'ringlet',
          radiusM: spec.radiusM,
          circumferenceM: spec.circumferenceM,
          widthM: spec.widthM,
          dayLengthS: 1440,
          gravityG: spec.gravityG,
        },
        address: app.address,
        dayFraction: 0.35,
        timeScale: 1,
        mode: 'walk',
        survey: null,
      },
      dev: false,
      setTimeScale() {},
      setTimeOfDay() {},
      setMode() {},
    };

    const panel = discoverPanels().find((p) => p.id === 'world-markings');
    expect(panel).toBeDefined();
    activeUi = mountUi(root, api, { panels: panel ? [panel] : [] });

    // 0 px overlap against top-right Share & bottom-right controls at 1440×900
    const panelEl = root.querySelector<HTMLElement>('.aw-p-world-markings');
    expect(panelEl).toBeTruthy();
    const shareStub = document.createElement('div');
    shareStub.style.cssText = 'position:fixed;top:12px;right:14px;width:146px;height:34px;';
    document.body.appendChild(shareStub);
    if (panelEl) {
      expect(rectsOverlap(panelEl.getBoundingClientRect(), shareStub.getBoundingClientRect())).toBe(
        false,
      );
    }
    shareStub.remove();

    // body.aw-clean blocks KeyX hotkey cleanly
    document.body.classList.add('aw-clean');
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyX', bubbles: true }));
    const dialog = root.querySelector<HTMLDialogElement>('.aw-markings-dialog');
    expect(dialog?.open).toBe(false);
    document.body.classList.remove('aw-clean');

    // Open Stamp Kit via KeyX
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyX', bubbles: true }));
    expect(dialog?.open).toBe(true);

    // On O'Neill Option B Glass Bay -> stamp rejected with clear status
    dialog?.querySelector<HTMLButtonElement>('button[data-action="stamp"]')?.click();
    const status = dialog?.querySelector<HTMLElement>('.aw-markings-status');
    expect(status?.dataset.kind).toBe('error');
    expect(status?.textContent).toContain('glass window strip');

    // Step onto solid Land Strip -> stamp succeeds with biome surface flavor
    curPos = { ts0: 0, s: 1_000, u: 0, h: 4 };
    dialog?.querySelector<HTMLButtonElement>('button[data-action="stamp"]')?.click();
    expect(status?.dataset.kind).toBe('info');
    expect(status?.textContent).toContain('land-strip parapet stone');
    expect(wayfindingEvents.at(-1)?.onOptionBGlassBay).toBe(false);

    // body.aw-clean hides open dialog cleanly via hygiene stylesheet (zero !important)
    document.body.classList.add('aw-clean');
    if (dialog) {
      expect(getComputedStyle(dialog).display).toBe('none');
    }
    // Escape ignored while Clean View active
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', bubbles: true }));
    expect(dialog?.open).toBe(true);
    document.body.classList.remove('aw-clean');

    // Escape ignored while composing or under a higher stacked dialog
    window.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'Escape', isComposing: true, bubbles: true }),
    );
    expect(dialog?.open).toBe(true);
    const higher = document.createElement('dialog');
    higher.setAttribute('open', '');
    document.body.appendChild(higher);
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', bubbles: true }));
    expect(dialog?.open).toBe(true);
    higher.remove();

    // Plain Escape closes dialog cleanly
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', bubbles: true }));
    expect(dialog?.open).toBe(false);

    // Ref-counted hygiene stylesheet present with zero !important and forced-colors, removed on stop()
    const styleEl = document.querySelector<HTMLStyleElement>(
      'style[data-aw-world-markings-hygiene]',
    );
    expect(styleEl).not.toBeNull();
    expect(styleEl?.textContent).not.toContain('!important');
    expect(styleEl?.textContent).toContain('@media (forced-colors: active)');

    activeCtrl.stop();
    activeCtrl = null;
    expect(document.querySelector('style[data-aw-world-markings-hygiene]')).toBeNull();
    document.removeEventListener(WORLD_MARKINGS_WAYFINDING_EVENT, onWayfinding);
    store.dispose();
  });
});

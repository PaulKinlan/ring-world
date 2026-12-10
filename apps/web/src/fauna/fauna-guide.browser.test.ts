import type { RingPos, RingSpec } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import { discoverPanels, mountUi, type UiApi } from '@arcward/ui';
import { afterEach, describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import type { App } from '../app.ts';
import { attachFaunaExperience, type FaunaController } from './boot.ts';

function rectsOverlap(a: DOMRect, b: DOMRect): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

let activeRoot: HTMLElement | null = null;
let activeUi: { destroy(): void } | null = null;
let activeCtrl: FaunaController | null = null;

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

describe('apps/web/src/fauna v3 Field Guide (Chromium 1440×900)', () => {
  it('mounts Fauna Guide with Option B & biome flavor, 0 px HUD overlap, body.aw-clean, Escape isolation & forced-colors hygiene', async () => {
    await page.viewport(1440, 900);

    const base = ringSpecFromName('amber-reach', { ringClass: 'ringlet' }).spec;
    const spec = {
      ...base,
      ends: 'caps',
      bands: 3,
      circumferenceM: 24_576,
      generator: 'oneill-banded-v1',
    } as unknown as RingSpec;

    const pos: RingPos = { ts0: 0, s: 6_000, u: 0, h: 12 };
    const app = {
      spec,
      address: { ring: spec.name, overrides: { ringClass: 'ringlet' }, flags: ['fauna'] },
      readLiveView: () => ({ tick: 1, pos, look: [0, 0] as const }),
      readCurrentView: () => ({ pos, look: [0, 0] as const, timeS: 43_200, mode: 'walk' as const }),
      onRingChange: () => () => {},
    } as unknown as App;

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
        dayFraction: 0.4,
        timeScale: 1,
        mode: 'walk',
        survey: null,
      },
      dev: false,
      setTimeScale() {},
      setTimeOfDay() {},
      setMode() {},
    };

    const panel = discoverPanels().find((p) => p.id === 'fauna-guide');
    expect(panel).toBeDefined();
    activeUi = mountUi(root, api, { panels: panel ? [panel] : [] });

    activeCtrl = attachFaunaExperience(app, {
      intervalMs: 0,
      guideStorage: null,
    });

    const panelEl = root.querySelector<HTMLElement>('.aw-p-fauna-guide');
    expect(panelEl).toBeTruthy();
    expect(panelEl?.hidden).toBe(false);
    expect(activeCtrl.snapshot?.onOptionBGlass).toBe(true);
    expect(activeCtrl.snapshot?.habitatLabel).toBe("O'Neill 3+3 · Glass Window");

    // 0 px overlap against top-right Share pill at 1440×900
    const shareStub = document.createElement('div');
    shareStub.style.cssText = 'position:fixed;top:12px;right:14px;width:146px;height:34px;';
    document.body.appendChild(shareStub);
    if (panelEl) {
      expect(rectsOverlap(panelEl.getBoundingClientRect(), shareStub.getBoundingClientRect())).toBe(
        false,
      );
    }
    shareStub.remove();

    // body.aw-clean blocks Shift+K hotkey cleanly
    document.body.classList.add('aw-clean');
    window.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'KeyK', shiftKey: true, bubbles: true }),
    );
    const dialog = root.querySelector<HTMLDialogElement>('dialog.aw-fguide-dialog');
    expect(dialog?.open ?? false).toBe(false);
    document.body.classList.remove('aw-clean');

    // Open Creature Field Guide via Shift+K
    window.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'KeyK', shiftKey: true, bubbles: true }),
    );
    const openDlg = root.querySelector<HTMLDialogElement>('dialog.aw-fguide-dialog');
    expect(openDlg).toBeTruthy();
    expect(openDlg?.open).toBe(true);
    expect(openDlg?.textContent).toContain('land-strip pastures');

    // body.aw-clean hides open dialog cleanly via hygiene stylesheet and blocks Escape
    document.body.classList.add('aw-clean');
    if (openDlg) {
      expect(getComputedStyle(openDlg).display).toBe('none');
    }
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', bubbles: true }));
    expect(openDlg?.open).toBe(true);
    document.body.classList.remove('aw-clean');

    // Escape ignored while composing or under a higher stacked modal
    window.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'Escape', isComposing: true, bubbles: true }),
    );
    expect(openDlg?.open).toBe(true);
    const higher = document.createElement('dialog');
    higher.setAttribute('open', '');
    document.body.appendChild(higher);
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', bubbles: true }));
    expect(openDlg?.open).toBe(true);
    higher.remove();

    // Plain Escape closes dialog cleanly
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', bubbles: true }));
    expect(openDlg?.open).toBe(false);

    // Ref-counted hygiene stylesheet present with zero !important & forced-colors, removed on stop()
    const styleEl = document.querySelector<HTMLStyleElement>('style[data-aw-fauna-guide-hygiene]');
    expect(styleEl).not.toBeNull();
    expect(styleEl?.textContent).not.toContain('!important');
    expect(styleEl?.textContent).toContain('@media (forced-colors: active)');

    activeCtrl.stop();
    activeCtrl = null;
    expect(document.querySelector('style[data-aw-fauna-guide-hygiene]')).toBeNull();
  });
});

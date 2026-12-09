import type { Feature, RingPos } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import { discoverPanels, mountUi, type UiApi } from '@arcward/ui';
import { afterEach, describe, expect, it } from 'vitest';
import type { App } from '../app.ts';
import { attachRingThermals, type RingThermalsController } from '../thermals/boot.ts';

let activeRoot: HTMLElement | null = null;
let activeUi: { destroy(): void } | null = null;
let activeCtrl: RingThermalsController | null = null;

afterEach(() => {
  activeCtrl?.stop();
  activeCtrl = null;
  activeUi?.destroy();
  activeUi = null;
  activeRoot?.remove();
  activeRoot = null;
  document.documentElement.classList.remove('aw-clean');
});

describe('flags/ring-thermals end-to-end (Chromium)', () => {
  it('handles async panel mount order, live variometer updates, KeyL toggle, clean-view & dialog guards', () => {
    const spec = ringSpecFromName('kulnon-berosrus', { ringClass: 'small' }).spec;
    let currentPos: RingPos = { ts0: 2, s: 100, u: 0, h: 80 };
    let nowMs = 1_000;

    const spireFeature: Feature = {
      id: 101,
      kind: 'peak',
      pos: { ts0: 2, s: 100, u: 0, h: 10 },
      score: 0.95,
      sizeM: 420,
      nameSeed: 101,
    };

    const app: Pick<App, 'spec' | 'readLiveView' | 'readCurrentView' | 'onRingChange'> = {
      spec,
      readLiveView: () => ({ tick: 120, pos: currentPos, look: [0, 0] }),
      readCurrentView: () => ({ pos: currentPos, look: [0, 0], timeS: 0, mode: 'walk' }),
      onRingChange: () => () => {},
    };

    // Boot controller BEFORE mounting UI panel to prove the #959 RING_THERMALS_READY_EVENT handshake!
    activeCtrl = attachRingThermals(app, {
      intervalMs: 100,
      getGroundHeightM: () => 10,
      featuresOverride: [spireFeature],
      nowMs: () => nowMs,
    });

    const root = document.createElement('div');
    root.style.position = 'fixed';
    root.style.inset = '0';
    root.style.width = '1280px';
    root.style.height = '720px';
    document.body.append(root);
    activeRoot = root;

    const api: UiApi = {
      presets: [{ id: 'small', name: 'Small' }],
      initial: {
        ring: {
          name: spec.name,
          ringClass: 'small',
          radiusM: spec.radiusM,
          circumferenceM: spec.circumferenceM,
          widthM: spec.widthM,
          dayLengthS: 1440,
          gravityG: spec.gravityG,
        },
        address: {
          ring: spec.name,
          overrides: { ringClass: 'small' },
          flags: ['ring-thermals'],
        },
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

    const thermalsPanel = discoverPanels().find((p) => p.id === 'thermals');
    expect(thermalsPanel).toBeDefined();
    activeUi = mountUi(root, api, { panels: thermalsPanel ? [thermalsPanel] : [] });

    // Panel mounted AFTER boot must immediately render live spire uplift via READY replay.
    const panelEl = root.querySelector<HTMLElement>('.aw-p-thermals');
    expect(panelEl).not.toBeNull();
    expect(panelEl?.hidden).toBe(false);
    expect(panelEl?.querySelector('.aw-th-badge')?.textContent).toBe('Spire Uplift');
    expect(panelEl?.querySelector('.aw-th-rate')?.getAttribute('data-polarity')).toBe('lift');

    // Simulate gliding forward inside the spire and confirm aloft subline renders.
    currentPos = { ts0: 2, s: 101.8, u: 0, h: 80.9 };
    nowMs += 100;
    activeCtrl.sampleNow();
    const subEl = panelEl?.querySelector<HTMLElement>('.aw-th-sub');
    expect(subEl?.hidden).toBe(false);
    expect(subEl?.textContent).toContain('Gliding');

    // KeyL ignored in clean view and with modifier keys.
    document.documentElement.classList.add('aw-clean');
    expect(getComputedStyle(panelEl as HTMLElement).display).toBe('none');
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyL', bubbles: true }));
    expect(activeCtrl.visible).toBe(true);
    document.documentElement.classList.remove('aw-clean');

    window.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'KeyL', ctrlKey: true, bubbles: true }),
    );
    expect(activeCtrl.visible).toBe(true);

    // KeyL ignored while a modal <dialog open> is shown.
    const dlg = document.createElement('dialog');
    dlg.setAttribute('open', '');
    root.append(dlg);
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyL', bubbles: true }));
    expect(activeCtrl.visible).toBe(true);
    dlg.remove();

    // Bare KeyL toggles pill off and back on cleanly.
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyL', bubbles: true }));
    expect(activeCtrl.visible).toBe(false);
    expect(panelEl?.hidden).toBe(true);

    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyL', bubbles: true }));
    expect(activeCtrl.visible).toBe(true);
    expect(panelEl?.hidden).toBe(false);

    // Stopping controller hides the dormant pill cleanly.
    activeCtrl.stop();
    activeCtrl = null;
    expect(panelEl?.hidden).toBe(true);
  });
});

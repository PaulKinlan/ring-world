import { ringSpecFromName } from '@arcward/ringspec';
import { A11Y_SETTINGS_STORAGE_KEY, discoverPanels, mountUi } from '@arcward/ui';
import { afterEach, describe, expect, it } from 'vitest';
import { attachA11ySettings } from '../a11y-settings/boot.ts';
import type { App } from '../app.ts';

describe('a11y-settings end-to-end Chromium integration (#1364)', () => {
  const cleanups: Array<() => void> = [];
  const roots: HTMLElement[] = [];

  afterEach(() => {
    try {
      window.localStorage.removeItem(A11Y_SETTINGS_STORAGE_KEY);
    } catch {
      // Ignore storage cleanup issues.
    }
    while (cleanups.length > 0) cleanups.pop()?.();
    while (roots.length > 0) roots.pop()?.remove();
  });

  it('stays dormant without flag, mounts panel live via @arcward/ui, applies 200% scale + HC onto .aw-ui, and tears down cleanly', () => {
    const spec = ringSpecFromName('amber-reach', { ringClass: 'ringlet' }).spec;
    const root = document.createElement('div');
    document.body.appendChild(root);
    roots.push(root);

    const a11yPanel = discoverPanels().find((p) => p.id === 'a11y-settings');
    expect(a11yPanel).toBeDefined();
    if (!a11yPanel) return;

    const ui = mountUi(
      root,
      {
        presets: [],
        dev: false,
        initial: {
          ring: {
            name: spec.name,
            ringClass: spec.ringClass,
            radiusM: spec.radiusM,
            circumferenceM: spec.circumferenceM,
            widthM: spec.widthM,
            dayLengthS: 30 * 3600,
            gravityG: spec.gravityG,
            totalSectors: 2048,
            spectacles: [],
          },
          address: {
            ring: spec.name,
            sector: 'basne-gen',
            x: 0,
            y: 0,
            t: 0.35,
            look: [0, 0],
            overrides: {},
            flags: ['a11y-settings'],
          },
          dayFraction: 0.35,
          timeScale: 1,
          mode: 'walk',
          survey: null,
        },
        setTimeScale() {},
        setTimeOfDay() {},
        setMode() {},
      },
      { panels: [a11yPanel] },
    );
    cleanups.push(() => ui.destroy());
    ui.flush();

    const panelHost = root.querySelector<HTMLElement>('[data-panel="a11y-settings"]');
    expect(panelHost?.hidden).toBe(true);

    const ctrl = attachA11ySettings({ spec } as unknown as App);
    cleanups.push(() => ctrl.stop());

    expect(panelHost?.hidden).toBe(false);
    const openBtn = panelHost?.querySelector<HTMLButtonElement>('button.aw-a11y-open');
    openBtn?.click();

    const preset200 = panelHost?.querySelector<HTMLButtonElement>(
      'button.aw-a11y-preset[data-scale="2"]',
    );
    preset200?.click();
    const hcBtn = panelHost?.querySelector<HTMLButtonElement>(
      'button.aw-a11y-toggle[data-pref="highContrast"]',
    );
    hcBtn?.click();

    const awUi = root.querySelector<HTMLElement>('.aw-ui');
    expect(awUi?.style.getPropertyValue('--aw-scale')).toBe('2.00');
    expect(awUi?.getAttribute('data-aw-hc')).toBe('true');
    expect(window.localStorage.getItem(A11Y_SETTINGS_STORAGE_KEY)).toContain('"uiScale":2');

    ctrl.stop();
    expect(panelHost?.hidden).toBe(true);
    expect(document.documentElement.hasAttribute('data-aw-reduced-motion')).toBe(false);
  });
});

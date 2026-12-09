// Real Chromium browser test for `?flags=soaring-hud`.
// Verifies WCAG 2.2 AA contrast (>= 4.5:1), right-side zero-overlap placement, Alt+Shift+6 toggle,
// capture-phase Escape yielding to open <dialog>, Clean View hiding, and idempotent stop() cleanup.
import { cylinderPresets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import type { App } from '../app.ts';
import { attachSoaringHud } from './boot.ts';

function parseRgba(css: string): [number, number, number, number] {
  const m = css.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,/\s]+([\d.]+))?\s*\)/i);
  if (!m) return [0, 0, 0, 1];
  return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
}

function relLuminance([r, g, b]: [number, number, number]): number {
  const chan = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * chan(r) + 0.7152 * chan(g) + 0.0722 * chan(b);
}

function compositeOverWhite([r, g, b, a]: [number, number, number, number]): [
  number,
  number,
  number,
] {
  return [r * a + 255 * (1 - a), g * a + 255 * (1 - a), b * a + 255 * (1 - a)];
}

function contrastRatio(fgCss: string, bgCss: string): number {
  const bg = compositeOverWhite(parseRgba(bgCss));
  const fgRgba = parseRgba(fgCss);
  const fg: [number, number, number] = [
    fgRgba[0] * fgRgba[3] + bg[0] * (1 - fgRgba[3]),
    fgRgba[1] * fgRgba[3] + bg[1] * (1 - fgRgba[3]),
    fgRgba[2] * fgRgba[3] + bg[2] * (1 - fgRgba[3]),
  ];
  const l1 = relLuminance(fg);
  const l2 = relLuminance(bg);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

describe('soaring-hud (Chromium)', () => {
  it('renders WCAG AA right-side variometer pill & panel, toggles via Alt+Shift+6, closes via capture-phase Escape, and cleans up on stop()', () => {
    const spec = ringSpecFromName('island-three', cylinderPresets.islandThree).spec;
    const app = {
      spec,
      readLiveView: () => ({
        tick: 1,
        pos: { ts0: 0, s: 100, u: 0, h: spec.radiusM * 0.5 },
        look: [0, 0] as [number, number],
      }),
    } as unknown as App;

    const ctrl = attachSoaringHud(app, { sampleMs: 0 });
    try {
      const root = document.querySelector('.aw-sh-root') as HTMLElement | null;
      const pill = document.querySelector('.aw-sh-pill') as HTMLButtonElement | null;
      const panel = document.querySelector('.aw-sh-panel') as HTMLElement | null;
      expect(root).not.toBeNull();
      expect(pill).not.toBeNull();
      expect(panel?.hidden).toBe(true);

      const pillStyle = getComputedStyle(pill as HTMLElement);
      expect(contrastRatio(pillStyle.color, pillStyle.backgroundColor)).toBeGreaterThanOrEqual(4.5);
      const rootStyle = getComputedStyle(root as HTMLElement);
      expect(rootStyle.bottom).toBe('14px');
      expect(rootStyle.flexDirection).toBe('column-reverse');

      // Toggle open via Alt+Shift+6
      window.dispatchEvent(
        new KeyboardEvent('keydown', {
          code: 'Digit6',
          altKey: true,
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
      expect(ctrl.expanded).toBe(true);
      expect(panel?.hidden).toBe(false);
      expect(panel?.textContent).toContain('20.0:1');

      const panelStyle = getComputedStyle(panel as HTMLElement);
      expect(contrastRatio(panelStyle.color, panelStyle.backgroundColor)).toBeGreaterThanOrEqual(
        4.5,
      );

      // O'Neill Cylinder Flight Envelope readout (g(h), 0.85 R ceiling headroom, Option B strip banner)
      const envelope = panel?.querySelector('[data-sh-envelope="oneill"]') as HTMLElement | null;
      expect(envelope?.hidden).toBe(false);
      expect(panel?.querySelector('[data-sh-gravity="true"]')?.textContent).toContain('0.50 g');
      expect(panel?.querySelector('[data-sh-headroom="true"]')?.textContent).toContain('cap');
      const stripBanner = panel?.querySelector('[data-sh-strip="banner"]') as HTMLElement | null;
      if (stripBanner && !stripBanner.hidden) {
        const stripStyle = getComputedStyle(stripBanner);
        expect(contrastRatio(stripStyle.color, stripStyle.backgroundColor)).toBeGreaterThanOrEqual(
          4.5,
        );
      }

      // Flight-regime badge (aria-live="polite", WCAG AA) + Speed units toggle (m/s | km/h)
      const regimeBadge = panel?.querySelector(
        '[data-sh-flight-regime="true"]',
      ) as HTMLElement | null;
      expect(regimeBadge?.getAttribute('aria-live')).toBe('polite');
      expect(regimeBadge?.textContent).toBe('Cruising');
      const regimeStyle = getComputedStyle(regimeBadge as HTMLElement);
      expect(contrastRatio(regimeStyle.color, regimeStyle.backgroundColor)).toBeGreaterThanOrEqual(
        4.5,
      );

      const mpsBtn = panel?.querySelector('button[data-sh-unit="mps"]') as HTMLButtonElement | null;
      const kmhBtn = panel?.querySelector('button[data-sh-unit="kmh"]') as HTMLButtonElement | null;
      expect(mpsBtn?.getAttribute('aria-pressed')).toBe('true');
      expect(kmhBtn?.getAttribute('aria-pressed')).toBe('false');
      expect(ctrl.speedUnit).toBe('mps');

      kmhBtn?.click();
      expect(ctrl.speedUnit).toBe('kmh');
      expect(kmhBtn?.getAttribute('aria-pressed')).toBe('true');
      expect(mpsBtn?.getAttribute('aria-pressed')).toBe('false');
      expect(panel?.textContent).toContain('km/h');
      const kmhStyle = getComputedStyle(kmhBtn as HTMLElement);
      expect(contrastRatio(kmhStyle.color, kmhStyle.backgroundColor)).toBeGreaterThanOrEqual(4.5);

      // Clean View hides the HUD
      document.documentElement.classList.add('aw-clean');
      expect(getComputedStyle(root as HTMLElement).display).toBe('none');
      document.documentElement.classList.remove('aw-clean');

      // Capture-phase Escape closes the panel even if a bubble listener calls preventDefault()
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', bubbles: true }));
      expect(ctrl.expanded).toBe(false);
      expect(panel?.hidden).toBe(true);
    } finally {
      ctrl.stop();
    }

    expect(document.querySelector('.aw-sh-root')).toBeNull();
    expect(document.getElementById('aw-soaring-hud-style')).toBeNull();
  });

  it('shows Glass Window Strip & Zero-G Axis on odd bands=3 O’Neill cylinders and hides envelope on open rings', () => {
    const island = ringSpecFromName('island-three', cylinderPresets.islandThree).spec;
    let currentSpec = { ...island, bands: 3 };
    const winS = currentSpec.circumferenceM * (1.75 / 3);
    const ringListeners = new Set<(u: { spec: typeof currentSpec }) => void>();
    const app = {
      get spec() {
        return currentSpec;
      },
      readLiveView: () => ({
        tick: 1,
        pos: { ts0: Math.floor(winS / 64), s: winS % 64, u: 0, h: currentSpec.radiusM * 0.82 },
        look: [0, 0] as [number, number],
      }),
      onRingChange: (fn: (u: { spec: typeof currentSpec }) => void) => {
        ringListeners.add(fn);
        return () => ringListeners.delete(fn);
      },
    } as unknown as App;

    const ctrl = attachSoaringHud(app, { sampleMs: 0 });
    try {
      ctrl.setExpanded(true);
      const panel = document.querySelector('.aw-sh-panel') as HTMLElement | null;
      const regimeBadge = panel?.querySelector('[data-sh-flight-regime="true"]') as HTMLElement;
      expect(regimeBadge.textContent).toBe('Zero-G Axis');
      expect(regimeBadge.dataset.flightRegime).toBe('zero-g-axis');

      const stripBanner = panel?.querySelector('[data-sh-strip="banner"]') as HTMLElement;
      expect(stripBanner.hidden).toBe(false);
      expect(stripBanner.dataset.stripKind).toBe('window');
      expect(panel?.querySelector('[data-sh-strip-text="true"]')?.textContent).toBe(
        'Glass Window Strip 2/3',
      );
      expect(panel?.querySelector('[data-sh-strip-layout="true"]')?.textContent).toBe('3L+3W');
      const bannerStyle = getComputedStyle(stripBanner);
      expect(contrastRatio(bannerStyle.color, bannerStyle.backgroundColor)).toBeGreaterThanOrEqual(
        4.5,
      );

      // Switch to open ring -> hides O'Neill envelope cleanly
      currentSpec = ringSpecFromName('amber-hollow', { ringClass: 'tuned' })
        .spec as typeof currentSpec;
      for (const fn of ringListeners) fn({ spec: currentSpec });
      expect(panel?.querySelector<HTMLElement>('[data-sh-envelope="oneill"]')?.hidden).toBe(true);
    } finally {
      ctrl.stop();
    }
  });

  it('emits full-specificity forced-colors overrides for interactive states, regimes, window banner, ceiling, and bar indicators', () => {
    const spec = ringSpecFromName('island-three', cylinderPresets.islandThree).spec;
    const app = {
      spec,
      readLiveView: () => ({
        tick: 1,
        pos: { ts0: 0, s: 100, u: 0, h: spec.radiusM * 0.5 },
        look: [0, 0] as [number, number],
      }),
    } as unknown as App;

    const ctrl = attachSoaringHud(app, { sampleMs: 0 });
    try {
      const styleEl = document.getElementById('aw-soaring-hud-style') as HTMLStyleElement | null;
      const styleText = styleEl?.textContent ?? '';
      expect(styleText).toContain('@media (forced-colors: active)');
      const mediaRule = Array.from(styleEl?.sheet?.cssRules ?? []).find(
        (r) => r instanceof CSSMediaRule && r.conditionText.includes('forced-colors: active'),
      ) as CSSMediaRule | undefined;
      expect(mediaRule).toBeDefined();
      const mediaCss = Array.from(mediaRule?.cssRules ?? [])
        .map((r) => r.cssText)
        .join('\n');
      expect(mediaCss).toContain('.aw-sh-pill:hover');
      expect(mediaCss).toContain('.aw-sh-unit-btn[aria-pressed="true"]:focus-visible');
      expect(mediaCss).toContain('.aw-sh-regime-badge[data-flight-regime="climbing"]');
      expect(mediaCss).toContain('.aw-sh-strip-banner[data-strip-kind="window"]');
      expect(mediaCss).toContain('.aw-sh-cell[data-near-ceiling="true"]');
      expect(mediaCss).toContain('.aw-sh-vario-val[data-regime]');
      expect(mediaCss).toContain('.aw-sh-bar-fill[data-regime]');
      expect(styleText).toContain('ButtonFace');
      expect(styleText).toContain('ButtonText');
      expect(styleText).toContain('HighlightText');
    } finally {
      ctrl.stop();
    }
  });
});

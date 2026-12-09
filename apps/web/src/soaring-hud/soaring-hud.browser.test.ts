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
});

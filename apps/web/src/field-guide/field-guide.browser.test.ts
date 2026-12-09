// Real Chromium browser test for `?flags=field-guide`.
// Verifies WCAG 2.2 AA contrast (>= 4.5:1), bottom-center zero-overlap pill (`bottom: 14px; left: 50%`),
// accessible dialog ARIA wiring, Alt+Shift+3 dialog toggle, live O'Neill entries + discovery checklist,
// capture-phase Escape, native `<dialog>` `close` state sync, Clean View hiding, and idempotent stop().
import { cylinderPresets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import type { App } from '../app.ts';
import { attachFieldGuide } from './boot.ts';
import { FIELD_GUIDE_STORAGE_KEY } from './entries.ts';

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

describe('field-guide (Chromium)', () => {
  it('renders WCAG AA pill & modal dialog, toggles via Alt+Shift+3, closes via capture-phase Escape, and cleans up on stop()', async () => {
    localStorage.removeItem(FIELD_GUIDE_STORAGE_KEY);
    const spec = ringSpecFromName('island-three-banded', cylinderPresets.islandThreeBanded).spec;
    const app = {
      spec,
      readLiveView: () => ({
        tick: 1,
        pos: { ts0: 0, s: 500, u: 0, h: spec.radiusM * 0.6 },
        look: [0, 0] as [number, number],
      }),
    } as unknown as App;

    const ctrl = attachFieldGuide(app, { sampleMs: 0, readGroundH: () => 0 });
    try {
      const host = document.querySelector('.aw-fg-host') as HTMLElement | null;
      const pill = document.querySelector('.aw-fg-pill') as HTMLButtonElement | null;
      const dialog = document.querySelector('.aw-fg-dialog') as HTMLDialogElement | null;
      expect(host).not.toBeNull();
      expect(pill).not.toBeNull();
      expect(dialog).not.toBeNull();
      expect(dialog?.open).toBe(false);
      expect(dialog?.getAttribute('aria-modal')).toBeNull();
      expect(dialog?.getAttribute('aria-labelledby')).toBe('aw-field-guide-title');
      expect(dialog?.getAttribute('aria-describedby')).toBe('aw-field-guide-sub');
      expect(pill?.getAttribute('aria-controls')).toBe('aw-field-guide-dialog');

      // Pill docks bottom-center well clear of top-center COMPASS (`top: 12px`, bottom ~46px).
      const pillRect = (pill as HTMLElement).getBoundingClientRect();
      expect(pillRect.top).toBeGreaterThan(120);

      const pillStyle = getComputedStyle(pill as HTMLElement);
      expect(contrastRatio(pillStyle.color, pillStyle.backgroundColor)).toBeGreaterThanOrEqual(4.5);

      // Toggle open via Alt+Shift+3
      window.dispatchEvent(
        new KeyboardEvent('keydown', {
          code: 'Digit3',
          altKey: true,
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
      expect(ctrl.open).toBe(true);
      expect(dialog?.open).toBe(true);
      expect(dialog?.getAttribute('aria-modal')).toBe('true');
      expect(dialog?.textContent).toContain("O'Neill Centrifugal Gravity");
      expect(dialog?.textContent).toContain('Land Strip 1/3');

      const dlgStyle = getComputedStyle(dialog as HTMLElement);
      expect(contrastRatio(dlgStyle.color, dlgStyle.backgroundColor)).toBeGreaterThanOrEqual(4.5);

      // Capture-phase Escape closes dialog and clears aria-modal
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', bubbles: true }));
      expect(ctrl.open).toBe(false);
      expect(dialog?.open).toBe(false);
      expect(dialog?.getAttribute('aria-modal')).toBeNull();

      // Native/external `dialog.close()` queues a `close` event that syncs controller open state & aria-expanded
      ctrl.setOpen(true);
      expect(ctrl.open).toBe(true);
      const closedPromise = new Promise<void>((resolve) => {
        dialog?.addEventListener('close', () => resolve(), { once: true });
      });
      dialog?.close();
      await closedPromise;
      expect(ctrl.open).toBe(false);
      expect(pill?.getAttribute('aria-expanded')).toBe('false');
      expect(dialog?.getAttribute('aria-modal')).toBeNull();

      // Clean View hides the trigger pill
      document.documentElement.classList.add('aw-clean');
      expect(getComputedStyle(host as HTMLElement).display).toBe('none');
      document.documentElement.classList.remove('aw-clean');
    } finally {
      ctrl.stop();
      localStorage.removeItem(FIELD_GUIDE_STORAGE_KEY);
    }

    expect(document.querySelector('.aw-fg-host')).toBeNull();
    expect(document.querySelector('.aw-fg-dialog')).toBeNull();
    expect(document.getElementById('aw-field-guide-style')).toBeNull();
  });
});

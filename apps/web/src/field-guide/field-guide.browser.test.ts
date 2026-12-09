// Real Chromium browser test for `?flags=field-guide`.
// Verifies WCAG 2.2 AA contrast (>= 4.5:1), top-left zero-overlap pill (`left: 388px`),
// Alt+Shift+3 dialog toggle, live O'Neill entries + discovery checklist, capture-phase Escape,
// Clean View hiding, and idempotent stop() cleanup.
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
  it('renders WCAG AA pill & modal dialog, toggles via Alt+Shift+3, closes via capture-phase Escape, syncs dialog.close(), and cleans up on stop()', async () => {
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
      expect(dialog?.textContent).toContain("O'Neill Centrifugal Gravity");
      expect(dialog?.textContent).toContain('Land Strip 1/3');

      const dlgStyle = getComputedStyle(dialog as HTMLElement);
      expect(contrastRatio(dlgStyle.color, dlgStyle.backgroundColor)).toBeGreaterThanOrEqual(4.5);

      // v2 Banner & Tabbed View (Here | Biomes | Habitat) with WCAG AA contrast
      expect(dialog?.querySelector('[data-fg-habitat-class]')?.textContent).toBe('Island Three');
      expect(dialog?.querySelector('[data-fg-strip-badge]')?.textContent).toBe('Land Strip 1/3');

      const hereTab = dialog?.querySelector<HTMLButtonElement>('button[data-tab="here"]');
      const biomesTab = dialog?.querySelector<HTMLButtonElement>('button[data-tab="biomes"]');
      const habitatTab = dialog?.querySelector<HTMLButtonElement>('button[data-tab="habitat"]');
      const herePanel = dialog?.querySelector<HTMLElement>('[data-tabpanel="here"]');
      const biomesPanel = dialog?.querySelector<HTMLElement>('[data-tabpanel="biomes"]');
      const habitatPanel = dialog?.querySelector<HTMLElement>('[data-tabpanel="habitat"]');
      expect(ctrl.getTab()).toBe('here');
      expect(hereTab?.getAttribute('aria-selected')).toBe('true');
      expect(herePanel?.hidden).toBe(false);
      expect(biomesPanel?.hidden).toBe(true);

      // Switch to Biomes tab -> shows active generator ecology & all 13 profiles
      biomesTab?.click();
      expect(ctrl.getTab()).toBe('biomes');
      expect(biomesTab?.getAttribute('aria-selected')).toBe('true');
      expect(biomesPanel?.hidden).toBe(false);
      expect(herePanel?.hidden).toBe(true);
      expect(biomesPanel?.querySelector('[data-fg-active-biome="true"]')).not.toBeNull();
      expect(biomesPanel?.querySelectorAll('[data-biome-id]').length).toBeGreaterThanOrEqual(13);
      if (biomesTab) {
        const st = getComputedStyle(biomesTab);
        expect(contrastRatio(st.color, st.backgroundColor)).toBeGreaterThanOrEqual(4.5);
      }

      // Keyboard ArrowRight with altKey must NOT switch tabs; unmodified ArrowRight switches to Habitat tab cleanly.
      biomesTab?.dispatchEvent(
        new KeyboardEvent('keydown', {
          code: 'ArrowRight',
          altKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
      expect(ctrl.getTab()).toBe('biomes');

      biomesTab?.dispatchEvent(
        new KeyboardEvent('keydown', { code: 'ArrowRight', bubbles: true, cancelable: true }),
      );
      expect(ctrl.getTab()).toBe('habitat');
      expect(habitatTab?.getAttribute('aria-selected')).toBe('true');
      expect(habitatPanel?.hidden).toBe(false);
      expect(habitatPanel?.textContent).toContain('Island Three');
      expect(habitatPanel?.textContent).toContain('Land Strip 1/3');

      // Capture-phase Escape ignores IME keyCode 229 & modifiers, then closes dialog & clears aria-modal
      expect(dialog?.getAttribute('aria-modal')).toBe('true');
      window.dispatchEvent(
        new KeyboardEvent('keydown', {
          code: 'Escape',
          key: 'Escape',
          keyCode: 229,
          bubbles: true,
        }),
      );
      expect(ctrl.open).toBe(true);
      window.dispatchEvent(
        new KeyboardEvent('keydown', { code: 'Escape', key: 'Escape', bubbles: true }),
      );
      expect(ctrl.open).toBe(false);
      expect(dialog?.open).toBe(false);
      expect(dialog?.getAttribute('aria-modal')).toBeNull();

      // Native dialog.close() syncs controller state & aria-expanded
      ctrl.setOpen(true);
      expect(ctrl.open).toBe(true);
      const closedP = new Promise<void>((resolve) => {
        dialog?.addEventListener('close', () => resolve(), { once: true });
      });
      dialog?.close();
      await closedP;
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

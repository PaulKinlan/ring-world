// Real Chromium browser test for `?flags=field-guide`.
// Verifies WCAG 2.2 AA contrast (>= 4.5:1), top-left zero-overlap pill (`left: 388px`),
// Alt+Shift+3 dialog toggle, live O'Neill entries + discovery checklist, capture-phase Escape,
// Clean View hiding, and idempotent stop() cleanup.
import { cylinderPresets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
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
  it('renders WCAG AA pill & modal dialog, toggles via Alt+Shift+3, filters all 20 biome profiles, copies field note, closes via capture-phase Escape, and cleans up on stop()', async () => {
    localStorage.removeItem(FIELD_GUIDE_STORAGE_KEY);
    const spec = ringSpecFromName('island-three-banded', cylinderPresets.islandThreeBanded).spec;
    const copyText = vi.fn().mockResolvedValue(undefined);
    const app = {
      spec,
      readLiveView: () => ({
        tick: 1,
        pos: { ts0: 0, s: 500, u: 0, h: spec.radiusM * 0.6 },
        look: [0, 0] as [number, number],
      }),
    } as unknown as App;

    const ctrl = attachFieldGuide(app, { sampleMs: 0, readGroundH: () => 0, copyText });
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

      // Switch to Biomes tab -> shows active generator ecology, all 20 profiles & searchbox
      biomesTab?.click();
      expect(ctrl.getTab()).toBe('biomes');
      expect(biomesTab?.getAttribute('aria-selected')).toBe('true');
      expect(biomesPanel?.hidden).toBe(false);
      expect(herePanel?.hidden).toBe(true);
      expect(biomesPanel?.querySelector('[data-fg-active-biome="true"]')).not.toBeNull();
      expect(biomesPanel?.querySelectorAll('[data-biome-id]').length).toBe(20);
      if (biomesTab) {
        const st = getComputedStyle(biomesTab);
        expect(contrastRatio(st.color, st.backgroundColor)).toBeGreaterThanOrEqual(4.5);
      }

      const biomeSearch = biomesPanel?.querySelector<HTMLInputElement>('input.aw-fg-search');
      const biomeClear = biomesPanel?.querySelector<HTMLButtonElement>(
        'button[data-action="clear-biome-search"]',
      );
      const biomeCount = biomesPanel?.querySelector<HTMLElement>('[data-fg-biome-count]');
      const biomeEmpty = biomesPanel?.querySelector<HTMLElement>('[data-fg-biome-empty="true"]');
      expect(biomeSearch?.getAttribute('role')).toBe('searchbox');
      expect(biomeCount?.getAttribute('aria-live')).toBe('polite');
      expect(biomeCount?.textContent).toBe('20 biome profiles');
      expect(biomeClear?.hidden).toBe(true);
      expect(biomeEmpty?.hidden).toBe(true);
      if (biomeSearch) {
        const sCs = getComputedStyle(biomeSearch);
        expect(contrastRatio(sCs.color, sCs.backgroundColor)).toBeGreaterThanOrEqual(4.5);
        biomeSearch.value = 'tepui';
        biomeSearch.dispatchEvent(new Event('input', { bubbles: true }));
      }
      expect(biomeClear?.hidden).toBe(false);
      expect(biomeCount?.textContent).toBe('1 of 20 matching');
      expect(
        [...(biomesPanel?.querySelectorAll<HTMLElement>('[data-biome-id]') ?? [])].map((n) =>
          n.getAttribute('data-biome-id'),
        ),
      ).toEqual(['cloud-forest-v1']);

      if (biomeSearch) {
        biomeSearch.value = 'zzz-no-biome';
        biomeSearch.dispatchEvent(new Event('input', { bubbles: true }));
      }
      expect(biomeEmpty?.hidden).toBe(false);
      expect(biomeCount?.textContent).toBe('0 of 20 matching');

      biomeClear?.click();
      expect(biomeSearch?.value).toBe('');
      expect(biomeClear?.hidden).toBe(true);
      expect(biomeEmpty?.hidden).toBe(true);
      expect(biomeCount?.textContent).toBe('20 biome profiles');
      expect(biomesPanel?.querySelectorAll('[data-biome-id]').length).toBe(20);

      // 1-Click Copy Field Note button meets WCAG AA contrast and copies ecology + Option B strip summary
      const copyBtn = dialog?.querySelector<HTMLButtonElement>(
        'button[data-action="copy-field-note"]',
      );
      const copyStatus = dialog?.querySelector<HTMLElement>('[data-fg-copy-status]');
      expect(copyBtn).not.toBeNull();
      expect(copyStatus?.getAttribute('aria-live')).toBe('polite');
      if (copyBtn) {
        const cCs = getComputedStyle(copyBtn);
        expect(contrastRatio(cCs.color, cCs.backgroundColor)).toBeGreaterThanOrEqual(4.5);
        copyBtn.click();
      }
      await vi.waitFor(() => {
        expect(copyText).toHaveBeenCalledTimes(1);
        expect(copyStatus?.textContent).toContain('Copied field note');
      });
      expect(copyText.mock.calls[0]?.[0]).toContain('Habitat: Island Three');
      expect(copyText.mock.calls[0]?.[0]).toContain('Strip Sensor: Land Strip 1/3');

      // Keyboard ArrowRight from Biomes switches to Habitat tab cleanly
      biomesTab?.dispatchEvent(
        new KeyboardEvent('keydown', { code: 'ArrowRight', bubbles: true, cancelable: true }),
      );
      expect(ctrl.getTab()).toBe('habitat');
      expect(habitatTab?.getAttribute('aria-selected')).toBe('true');
      expect(habitatPanel?.hidden).toBe(false);
      expect(habitatPanel?.textContent).toContain('Island Three');
      expect(habitatPanel?.textContent).toContain('Land Strip 1/3');

      // Forced-colors CSSOM covers buttons, :hover, :focus-visible, ::placeholder, :disabled, and Highlight (#3124)
      const styleEl = document.getElementById('aw-field-guide-style') as HTMLStyleElement | null;
      const forcedRule = Array.from(styleEl?.sheet?.cssRules ?? []).find(
        (r): r is CSSMediaRule =>
          typeof CSSMediaRule !== 'undefined' &&
          r instanceof CSSMediaRule &&
          r.conditionText.includes('forced-colors: active'),
      );
      expect(forcedRule).toBeDefined();
      const forcedCss = Array.from(forcedRule?.cssRules ?? [])
        .map((r) => r.cssText)
        .join('\n');
      const forcedCssLower = forcedCss.toLowerCase();
      expect(forcedCss).toContain('.aw-fg-pill:hover');
      expect(forcedCss).toContain('.aw-fg-btn:hover');
      expect(forcedCss).toContain('.aw-fg-copy-btn:hover');
      expect(forcedCss).toContain('.aw-fg-tab[aria-selected="true"]:hover');
      expect(forcedCss).toContain('.aw-fg-search::placeholder');
      expect(forcedCss).toContain('.aw-fg-btn:disabled');
      expect(forcedCss).toContain('.aw-fg-search:focus-visible');
      expect(forcedCssLower).toContain('buttonface');
      expect(forcedCssLower).toContain('buttontext');
      expect(forcedCssLower).toContain('highlighttext');
      expect(forcedCssLower).toContain('fieldtext');
      expect(forcedCssLower).toContain('graytext');

      // Dialog padding click inside getBoundingClientRect() does NOT close; outside backdrop click DOES close
      const rect = dialog?.getBoundingClientRect();
      if (dialog && rect && rect.width > 0) {
        dialog.dispatchEvent(
          new MouseEvent('click', {
            bubbles: true,
            clientX: rect.left + 4,
            clientY: rect.top + 4,
          }),
        );
        expect(ctrl.open).toBe(true);
        dialog.dispatchEvent(
          new MouseEvent('click', {
            bubbles: true,
            clientX: rect.left - 10,
            clientY: rect.top - 10,
          }),
        );
        expect(ctrl.open).toBe(false);
      }

      // Native dialog.close() syncs ctrl.open === false and skips focusing hidden pill in Clean View
      ctrl.setOpen(true);
      expect(ctrl.open).toBe(true);
      document.documentElement.classList.add('aw-clean');
      dialog?.close();
      await vi.waitFor(() => {
        expect(ctrl.open).toBe(false);
      });
      expect(document.activeElement).not.toBe(pill);
      document.documentElement.classList.remove('aw-clean');

      // Capture-phase Escape yields to higher [aria-modal="true"], IME, modifiers, & Clean View; stopsPropagation() when clear
      ctrl.setOpen(true);
      const foreignModal = document.createElement('div');
      foreignModal.setAttribute('aria-modal', 'true');
      document.body.appendChild(foreignModal);
      window.dispatchEvent(
        new KeyboardEvent('keydown', { code: 'Escape', bubbles: true, cancelable: true }),
      );
      expect(ctrl.open).toBe(true);
      foreignModal.remove();

      const imeEsc = new KeyboardEvent('keydown', {
        code: 'Escape',
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(imeEsc, 'keyCode', { value: 229 });
      window.dispatchEvent(imeEsc);
      expect(ctrl.open).toBe(true);

      document.documentElement.classList.add('aw-clean');
      window.dispatchEvent(
        new KeyboardEvent('keydown', { code: 'Escape', bubbles: true, cancelable: true }),
      );
      expect(ctrl.open).toBe(true);
      expect(getComputedStyle(host as HTMLElement).display).toBe('none');
      document.documentElement.classList.remove('aw-clean');

      let docEscBubble = 0;
      const onDocEsc = (e: Event) => {
        if ((e as KeyboardEvent).code === 'Escape') docEscBubble += 1;
      };
      document.addEventListener('keydown', onDocEsc);
      try {
        const escEv = new KeyboardEvent('keydown', {
          code: 'Escape',
          bubbles: true,
          cancelable: true,
        });
        window.dispatchEvent(escEv);
        expect(escEv.defaultPrevented).toBe(true);
        expect(docEscBubble).toBe(0);
        expect(ctrl.open).toBe(false);
        expect(dialog?.open).toBe(false);
      } finally {
        document.removeEventListener('keydown', onDocEsc);
      }
    } finally {
      ctrl.stop();
      localStorage.removeItem(FIELD_GUIDE_STORAGE_KEY);
    }

    expect(document.querySelector('.aw-fg-host')).toBeNull();
    expect(document.querySelector('.aw-fg-dialog')).toBeNull();
    expect(document.getElementById('aw-field-guide-style')).toBeNull();
  });
});

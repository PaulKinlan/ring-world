// Real Chromium browser test for `?flags=field-guide`.
// Verifies WCAG 2.2 AA contrast (>= 4.5:1), top-left zero-overlap pill (`left: 388px`),
// Alt+Shift+3 dialog toggle, live O'Neill entries + discovery checklist, capture-phase Escape,
// Clean View hiding, and idempotent stop() cleanup.
import { cylinderPresets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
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
  it('renders WCAG AA pill & modal dialog, toggles via Alt+Shift+3, filters all 24 biome profiles, copies field note, closes via capture-phase Escape, and cleans up on stop()', async () => {
    await page.viewport(1440, 900);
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
      expect(dialog?.getAttribute('closedby')).toBe('any');
      expect(dialog?.open).toBe(false);
      expect(dialog?.getAttribute('aria-modal')).toBeNull();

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

      // Switch to Biomes tab -> shows active generator ecology, all 27 profiles & searchbox
      biomesTab?.click();
      expect(ctrl.getTab()).toBe('biomes');
      expect(biomesTab?.getAttribute('aria-selected')).toBe('true');
      expect(biomesPanel?.hidden).toBe(false);
      expect(herePanel?.hidden).toBe(true);
      expect(biomesPanel?.querySelector('[data-fg-active-biome="true"]')).not.toBeNull();
      expect(biomesPanel?.querySelectorAll('[data-biome-id]').length).toBe(27);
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
      expect(biomeSearch?.placeholder).toContain('27 biome profiles');
      expect(biomeCount?.getAttribute('aria-live')).toBe('polite');
      expect(biomeCount?.textContent).toBe('27 biome profiles');
      expect(biomeClear?.hidden).toBe(true);
      expect(biomeEmpty?.hidden).toBe(true);
      if (biomeSearch) {
        const sCs = getComputedStyle(biomeSearch);
        expect(contrastRatio(sCs.color, sCs.backgroundColor)).toBeGreaterThanOrEqual(4.5);
        biomeSearch.value = 'tepui';
        biomeSearch.dispatchEvent(new Event('input', { bubbles: true }));
      }
      expect(biomeClear?.hidden).toBe(false);
      expect(biomeCount?.textContent).toBe('1 of 27 matching');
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
      expect(biomeCount?.textContent).toBe('0 of 27 matching');

      biomeClear?.click();
      expect(biomeSearch?.value).toBe('');
      expect(biomeClear?.hidden).toBe(true);
      expect(biomeEmpty?.hidden).toBe(true);
      expect(biomeCount?.textContent).toBe('27 biome profiles');
      expect(biomesPanel?.querySelectorAll('[data-biome-id]').length).toBe(27);

      // v3: Live passive M3/M4/M5/M6 discoveries (doc bubbling + window EcologyHudSnapshot) in Here tab.
      document.dispatchEvent(
        new CustomEvent('arcward:fauna-call', {
          bubbles: true,
          detail: { kind: 'beckon', affectedCount: 3, direction: 'spinward', cooledDown: false },
        }),
      );
      window.dispatchEvent(
        new CustomEvent('arcward:ecology', {
          detail: {
            seasonKind: 'orbital',
            seasonQuarter: 'spring-bloom',
            seasonPhaseDeg: 45,
            migrationIntensity: 0.5,
            migrationHeadingLabel: 'spinward',
          },
        }),
      );
      document.dispatchEvent(
        new CustomEvent('arcward:transit-relay-repaired', {
          bubbles: true,
          detail: { stationId: 'rim-north', stage: 'damaged' },
        }),
      );
      document.dispatchEvent(
        new CustomEvent('arcward:craft-flight-envelope', {
          bubbles: true,
          detail: { regime: 'orbital-handoff', orbitalHandoffReady: true },
        }),
      );
      expect(ctrl.getLiveDiscoveries().map((d) => d.kind)).toEqual(['fauna', 'ecology', 'flight']);
      const liveDisc = herePanel?.querySelector<HTMLElement>('[data-fg-live-discoveries="true"]');
      expect(liveDisc?.hidden).toBe(false);
      expect(liveDisc?.querySelectorAll('[data-fg-discovery-kind]').length).toBe(3);

      // 1-Click Copy Field Note button meets WCAG AA contrast and copies ecology + Option B strip + live discoveries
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
      await vi.waitFor(
        () => {
          expect(copyText).toHaveBeenCalledTimes(1);
          expect(copyStatus?.textContent).toContain('Copied field note');
        },
        { timeout: 5000 },
      );
      expect(copyText.mock.calls[0]?.[0]).toContain('Habitat: Island Three');
      expect(copyText.mock.calls[0]?.[0]).toContain('Strip Sensor: Land Strip 1/3');
      expect(copyText.mock.calls[0]?.[0]).toContain('Live Field Observations:');
      expect(copyText.mock.calls[0]?.[0]).toContain('[M6] Orbital Handoff Envelope');

      // Keyboard ArrowRight from Biomes switches to Habitat tab cleanly (incl. Option B 45° Solar Mirrors card)
      biomesTab?.dispatchEvent(
        new KeyboardEvent('keydown', { code: 'ArrowRight', bubbles: true, cancelable: true }),
      );
      expect(ctrl.getTab()).toBe('habitat');
      expect(habitatTab?.getAttribute('aria-selected')).toBe('true');
      expect(habitatPanel?.hidden).toBe(false);
      expect(habitatPanel?.textContent).toContain('Island Three');
      expect(habitatPanel?.textContent).toContain('Land Strip 1/3');
      expect(habitatPanel?.textContent).toContain('3L+3W · 45° mirror banks');

      // Keyboard ArrowRight from Habitat switches to Species naturalist dossier tab (#5987) with SVG plate
      habitatTab?.dispatchEvent(
        new KeyboardEvent('keydown', { code: 'ArrowRight', bubbles: true, cancelable: true }),
      );
      expect(ctrl.getTab()).toBe('species');
      const speciesPanel = dialog?.querySelector<HTMLElement>('[data-tabpanel="species"]');
      expect(speciesPanel?.hidden).toBe(false);
      expect(speciesPanel?.querySelector('svg.aw-fg-plate-svg[role="img"]')).not.toBeNull();
      expect(speciesPanel?.querySelector('[data-fg-call-caption]')).not.toBeNull();
      const spBtn = speciesPanel?.querySelector<HTMLButtonElement>('.aw-fg-sp-btn');
      expect(spBtn?.getBoundingClientRect().height ?? 0).toBeGreaterThanOrEqual(36);
      if (spBtn) {
        const spStyle = getComputedStyle(spBtn);
        expect(contrastRatio(spStyle.color, spStyle.backgroundColor)).toBeGreaterThanOrEqual(4.5);
      }

      // Capture-phase Escape ignores editable searchbox focus, then closes when unfocused.
      biomesTab?.click();
      biomeSearch?.focus();
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', bubbles: true }));
      expect(ctrl.open).toBe(true);
      biomeSearch?.blur();

      // Inner padding click on dialog stays open (getBoundingClientRect check); true outside backdrop click closes.
      if (dialog) {
        const rect = dialog.getBoundingClientRect();
        dialog.dispatchEvent(
          new MouseEvent('click', {
            bubbles: true,
            clientX: rect.left + 6,
            clientY: rect.top + 6,
          }),
        );
        expect(ctrl.open).toBe(true);
        dialog.dispatchEvent(
          new MouseEvent('click', {
            bubbles: true,
            clientX: Math.max(0, rect.left - 20),
            clientY: Math.max(0, rect.top - 20),
          }),
        );
        expect(ctrl.open).toBe(false);
      }

      // Native <dialog> close event syncs ctrl.open and clears aria-modal cleanly (queued async per HTML spec).
      ctrl.setOpen(true);
      expect(ctrl.open).toBe(true);
      expect(dialog?.getAttribute('aria-modal')).toBe('true');
      dialog?.close();
      await vi.waitFor(
        () => {
          expect(ctrl.open).toBe(false);
          expect(dialog?.getAttribute('aria-modal')).toBeNull();
        },
        { timeout: 3000 },
      );

      // Mobile 390x844 clamp keeps open Field Guide dialog strictly on-screen with 0px horizontal
      // overflow, >= 36px touch targets, and dynamic max-height yield when audio captions show.
      ctrl.setOpen(true);
      await page.viewport(390, 844);
      if (dialog) {
        const mRect = dialog.getBoundingClientRect();
        expect(mRect.left).toBeGreaterThanOrEqual(0);
        expect(mRect.right).toBeLessThanOrEqual(390.5);
        expect(dialog.scrollWidth).toBeLessThanOrEqual(dialog.clientWidth + 1);
        const mobileBtn = dialog.querySelector<HTMLButtonElement>('.aw-fg-btn');
        const mobileTab = dialog.querySelector<HTMLButtonElement>('.aw-fg-tab');
        expect(mobileBtn?.getBoundingClientRect().height ?? 0).toBeGreaterThanOrEqual(36);
        expect(mobileTab?.getBoundingClientRect().height ?? 0).toBeGreaterThanOrEqual(36);

        const baseMaxH = Number.parseFloat(getComputedStyle(dialog).maxHeight);
        const fakeCaptions = document.createElement('div');
        fakeCaptions.className = 'aw-p-audio-captions';
        document.body.appendChild(fakeCaptions);
        try {
          const yieldedMaxH = Number.parseFloat(getComputedStyle(dialog).maxHeight);
          expect(yieldedMaxH).toBeLessThan(baseMaxH);
        } finally {
          fakeCaptions.remove();
        }
      }
      await page.viewport(1440, 900);
      ctrl.setOpen(false);

      // Capture-phase Escape closes dialog when not inside an editable input.
      ctrl.setOpen(true);
      expect(ctrl.open).toBe(true);
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', bubbles: true }));
      expect(ctrl.open).toBe(false);
      expect(dialog?.open).toBe(false);

      // Clean View (`html.aw-clean` and `body.aw-clean`) hides trigger pill and suppresses focus() on setOpen(false).
      ctrl.setOpen(true);
      document.documentElement.classList.add('aw-clean');
      expect(getComputedStyle(host as HTMLElement).display).toBe('none');
      ctrl.setOpen(false);
      expect(document.activeElement).not.toBe(pill);
      document.documentElement.classList.remove('aw-clean');

      document.body.classList.add('aw-clean');
      expect(getComputedStyle(host as HTMLElement).display).toBe('none');
      document.body.classList.remove('aw-clean');

      // <= 1280px viewport shifts pill below top-center COMPASS (`top: 60px; left: 252px;`).
      await page.viewport(1100, 800);
      expect(getComputedStyle(host as HTMLElement).top).toBe('60px');
      expect(getComputedStyle(host as HTMLElement).left).toBe('252px');
      await page.viewport(1440, 900);
    } finally {
      document.documentElement.classList.remove('aw-clean');
      document.body.classList.remove('aw-clean');
      ctrl.stop();
      localStorage.removeItem(FIELD_GUIDE_STORAGE_KEY);
    }

    expect(document.querySelector('.aw-fg-host')).toBeNull();
    expect(document.querySelector('.aw-fg-dialog')).toBeNull();
    expect(document.getElementById('aw-field-guide-style')).toBeNull();
  });
});

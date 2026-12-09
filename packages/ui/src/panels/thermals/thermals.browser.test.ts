import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { discoverPanels } from '../../mount.ts';
import { mountFake } from '../../test-mount.ts';
import {
  RING_THERMALS_EVENT,
  RING_THERMALS_READY_EVENT,
  type RingThermalsHudDetail,
} from './types.ts';

function parseRgba(css: string): [number, number, number, number] {
  const m = css.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,/\s]+([\d.]+))?\s*\)/);
  if (!m) return [0, 0, 0, 1];
  return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
}

function relLuminance(r: number, g: number, b: number): number {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrastRatio(fgCss: string, bgCss: string): number {
  const [fr, fg, fb] = parseRgba(fgCss);
  const [br, bg, bb, ba] = parseRgba(bgCss);
  // Composite translucent scrim over worst-case bright sunlit sky (255, 255, 255).
  const cr = br * ba + 255 * (1 - ba);
  const cg = bg * ba + 255 * (1 - ba);
  const cb = bb * ba + 255 * (1 - ba);
  const l1 = relLuminance(fr, fg, fb);
  const l2 = relLuminance(cr, cg, cb);
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

function sendThermal(detail: RingThermalsHudDetail): void {
  document.dispatchEvent(new CustomEvent(RING_THERMALS_EVENT, { detail }));
}

describe('ring-thermals lift-variometer panel (#173)', () => {
  it('stays completely dormant (hidden, zero child DOM) until activated by RING_THERMALS_EVENT', () => {
    const thermalsMeta = discoverPanels().find((p) => p.id === 'thermals');
    expect(thermalsMeta).toBeDefined();
    expect(thermalsMeta?.area).toBe('bottom-left');
    expect(thermalsMeta?.order).toBe(25);

    const { panel, ui } = mountFake();
    const el = panel('thermals');
    expect(el.hidden).toBe(true);
    expect(el.childElementCount).toBe(0);

    ui.update({ dayFraction: 0.42 });
    ui.flush();
    expect(el.hidden).toBe(true);
    expect(el.childElementCount).toBe(0);
  });

  it('dispatches RING_THERMALS_READY_EVENT on mount and applies an immediate replay snapshot (#959)', () => {
    let readyCount = 0;
    const onReady = () => {
      readyCount++;
      sendThermal({
        active: true,
        liftMps: 7.5,
        source: 'terminator',
        terminatorPhase: 'dawn',
        gliding: true,
        airspeedMps: 18,
        effectiveG: 0.99,
      });
    };
    document.addEventListener(RING_THERMALS_READY_EVENT, onReady);
    try {
      const { panel } = mountFake();
      const el = panel('thermals');
      expect(readyCount).toBe(1);
      expect(el.hidden).toBe(false);
      expect(el.querySelector('.aw-th-rate')?.textContent).toBe('+7.5 m/s ↑');
      expect(el.querySelector('.aw-th-badge')?.textContent).toBe('Terminator Dawn');
      expect(el.querySelector('.aw-th-sub')?.textContent).toBe('Gliding · 18 m/s · 0.99 g');
    } finally {
      document.removeEventListener(RING_THERMALS_READY_EVENT, onReady);
    }
  });

  it('updates bipolar bar, directional glyphs, throttled aria-live, clean view, WCAG AA contrast, and < 0.15 ms budget', async () => {
    const { panel, ui } = mountFake();
    const el = panel('thermals');

    sendThermal({
      active: true,
      liftMps: 8.0,
      source: 'spire',
      gliding: true,
      airspeedMps: 20,
      effectiveG: 0.98,
    });
    expect(el.hidden).toBe(false);

    const rate = el.querySelector<HTMLElement>('.aw-th-rate') as HTMLElement;
    const badge = el.querySelector<HTMLElement>('.aw-th-badge') as HTMLElement;
    const fillPos = el.querySelector<HTMLElement>('.aw-th-fill-pos') as HTMLElement;
    const fillNeg = el.querySelector<HTMLElement>('.aw-th-fill-neg') as HTMLElement;
    const live = el.querySelector<HTMLElement>('.aw-th-live') as HTMLElement;

    expect(rate.textContent).toBe('+8.0 m/s ↑');
    expect(rate.getAttribute('data-polarity')).toBe('lift');
    expect(badge.textContent).toBe('Spire Uplift');
    expect(fillPos.style.transform).toBe('scaleX(0.5)');
    expect(fillNeg.style.transform).toBe('scaleX(0)');
    expect(live.textContent).toBe('Spire Uplift, +8.0 m/s ↑');

    // Same source at a different lift rate must NOT re-spam aria-live.
    sendThermal({ active: true, liftMps: 9.2, source: 'spire' });
    expect(rate.textContent).toBe('+9.2 m/s ↑');
    expect(live.textContent).toBe('Spire Uplift, +8.0 m/s ↑');

    // Transitioning to dusk sink updates polarity, negative fill, and announces once.
    sendThermal({ active: true, liftMps: -2.4, source: 'terminator', terminatorPhase: 'dusk' });
    expect(rate.textContent).toBe('-2.4 m/s ↓');
    expect(rate.getAttribute('data-polarity')).toBe('sink');
    expect(badge.textContent).toBe('Terminator Dusk');
    expect(fillPos.style.transform).toBe('scaleX(0)');
    expect(fillNeg.style.transform).toBe('scaleX(0.15)');
    expect(live.textContent).toBe('Terminator Dusk, -2.4 m/s ↓');

    // WCAG 2.2 AA contrast (>= 4.5:1) over worst-case bright sunlit backdrop.
    const bgCss = getComputedStyle(el).backgroundColor;
    const rateContrast = contrastRatio(getComputedStyle(rate).color, bgCss);
    const badgeContrast = contrastRatio(getComputedStyle(badge).color, bgCss);
    expect(rateContrast).toBeGreaterThanOrEqual(4.5);
    expect(badgeContrast).toBeGreaterThanOrEqual(4.5);

    // Reduced-motion rule must disable bar transitions.
    const sheet = el.querySelector('style')?.sheet;
    const reduced = [...(sheet?.cssRules ?? [])].find(
      (r): r is CSSMediaRule =>
        r instanceof CSSMediaRule && r.conditionText.includes('prefers-reduced-motion'),
    );
    expect(reduced).toBeTruthy();

    // Clean view hides the pill via CSS; KeyL visible:false hides via hidden attribute.
    ui.toggleCleanView?.(true);
    expect(getComputedStyle(el).display).toBe('none');
    ui.toggleCleanView?.(false);
    expect(getComputedStyle(el).display).not.toBe('none');

    sendThermal({ active: true, visible: false, liftMps: 4.0, source: 'cascade' });
    expect(el.hidden).toBe(true);
    sendThermal({ active: true, visible: true, liftMps: 4.0, source: 'cascade' });
    expect(el.hidden).toBe(false);

    // 10 Hz update cost benchmark: real budget < 0.15 ms; CI 10x guard < 1.5 ms (Rule 9 / #1039).
    const N = 200;
    const m = await measureBudget(() => {
      for (let i = 0; i < N; i++) {
        sendThermal({
          active: true,
          liftMps: ((i % 33) - 16) * 0.5,
          source: i % 2 === 0 ? 'spire' : 'cascade',
          gliding: true,
          airspeedMps: 18,
          effectiveG: 0.99,
        });
      }
    });
    const perUpdateRawMs = m.ms / N;
    const perUpdateNormMs = m.normalisedMs / N;
    console.info(
      `[ring-thermals ui] variometer update: raw=${perUpdateRawMs.toFixed(4)} ms norm=${perUpdateNormMs.toFixed(4)} ms/update (runner ${m.runnerFactor.toFixed(2)}x, budget 0.15 ms)`,
    );
    expect(perUpdateNormMs).toBeLessThan(1.5);

    // Teardown ignores subsequent events safely.
    ui.destroy();
    sendThermal({ active: true, liftMps: 12.0, source: 'waterfall' });
    expect(rate.textContent).not.toBe('+12.0 m/s ↑');
  });

  it('ignores array/null payloads, reports aria-valuenow 0.0 in the calm deadband, and returns to dormant on destroy (batch 3 guards)', () => {
    const { panel, ui } = mountFake();
    const el = panel('thermals');

    expect(() =>
      document.dispatchEvent(new CustomEvent(RING_THERMALS_EVENT, { detail: [{ active: true }] })),
    ).not.toThrow();
    expect(() =>
      document.dispatchEvent(new CustomEvent(RING_THERMALS_EVENT, { detail: null })),
    ).not.toThrow();
    expect(el.hidden).toBe(true);
    expect(el.childElementCount).toBe(0);

    sendThermal({ active: true, liftMps: -0.04, source: 'none' });
    expect(el.hidden).toBe(false);
    const bar = el.querySelector('.aw-th-bar') as HTMLElement;
    expect(bar.getAttribute('aria-valuenow')).toBe('0.0');
    expect(el.textContent).not.toContain('-0.0');

    ui.destroy();
    expect(el.hidden).toBe(true);
    expect(el.childElementCount).toBe(0);
    sendThermal({ active: true, liftMps: 6, source: 'spire' });
    expect(el.childElementCount).toBe(0);
  });
});

import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { discoverPanels } from '../../mount.ts';
import { mountFake } from '../../test-mount.ts';
import { mountRimAscenderPanel } from './panel.ts';
import {
  RIM_ASCENDER_EVENT,
  RIM_ASCENDER_READY_EVENT,
  type RimAscenderHudDetail,
} from './types.ts';

const SVG_NS = 'http://www.w3.org/2000/svg';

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

function sendRimAscender(detail: RimAscenderHudDetail): void {
  document.dispatchEvent(new CustomEvent(RIM_ASCENDER_EVENT, { detail }));
}

describe('rim-ascender barometric gauge & sky-track profile browser lifecycle (#173)', () => {
  it('stays completely dormant (hidden, zero child DOM, zero head <style>) until activated', () => {
    const meta = discoverPanels().find((p) => p.id === 'rim-ascender');
    expect(meta).toBeDefined();
    expect(meta?.area).toBe('bottom-left');
    expect(meta?.order).toBe(27);

    const { panel, ui } = mountFake();
    const el = panel('rim-ascender');
    expect(el.hidden).toBe(true);
    expect(el.childElementCount).toBe(0);
    expect(document.head.querySelector('style[data-aw-style="rim-ascender"]')).toBeNull();

    ui.update({ dayFraction: 0.42 });
    ui.flush();
    expect(el.hidden).toBe(true);
    expect(el.childElementCount).toBe(0);
    expect(document.head.querySelector('style[data-aw-style="rim-ascender"]')).toBeNull();
  });

  it('dispatches RIM_ASCENDER_READY_EVENT on mount and applies an immediate replay snapshot (#959)', () => {
    let readyCount = 0;
    const onReady = () => {
      readyCount++;
      sendRimAscender({
        active: true,
        phase: 'climb',
        altitudeM: 12_400,
        rimWallHeightM: 60_000,
        densityRatio: 0.23,
        climbSpeedMps: 180,
        comfortG: 1.42,
        coriolisGuidewayG: 0.18,
        vacuumSavingsPercent: 94,
      });
    };
    document.addEventListener(RIM_ASCENDER_READY_EVENT, onReady);
    try {
      const { panel } = mountFake();
      const el = panel('rim-ascender');
      expect(readyCount).toBe(1);
      expect(el.hidden).toBe(false);
      expect(el.getAttribute('role')).toBe('region');
      expect(el.querySelector('.aw-ra-alt')?.textContent).toBe('12.40 km ↑');
      expect(el.querySelector('.aw-ra-phase')?.textContent).toBe('Climb');
      expect(el.querySelector('.aw-ra-density')?.textContent).toBe('ρ/ρ₀ 0.23 · Cabin Pressurized');
      expect(el.querySelector('.aw-ra-thresholds')?.textContent).toBe(
        'Press 3.66 km · Vac 39.14 km',
      );
      expect(el.querySelector('.aw-ra-loads')?.textContent).toBe(
        '1.42 g load · 0.18 g Cor · +180 m/s',
      );
      expect(el.querySelector('.aw-ra-savings')?.textContent).toBe('-94% drag E');
    } finally {
      document.removeEventListener(RIM_ASCENDER_READY_EVENT, onReady);
    }
  });

  it('renders SVG climb/sky-track profile via SVG_NS, updates phases & threshold ticks, throttles aria-live, hides in Clean View, meets WCAG AA, and stays inside Rule-9 budget', async () => {
    const { panel, root } = mountFake();
    const el = panel('rim-ascender');

    sendRimAscender({
      active: true,
      phase: 'climb',
      altitudeM: 14_200,
      rimWallHeightM: 60_000,
      densityRatio: 0.19,
      climbSpeedMps: 180,
      comfortG: 1.38,
      coriolisGuidewayG: 0.16,
      tripProgress: 0.18,
    });

    const altEl = el.querySelector('.aw-ra-alt') as HTMLElement;
    const phaseEl = el.querySelector('.aw-ra-phase') as HTMLElement;
    const barEl = el.querySelector('.aw-ra-bar') as HTMLElement;
    const pressTick = el.querySelector('[data-threshold="pressurization"]') as HTMLElement;
    const vacTick = el.querySelector('[data-threshold="vacuum"]') as HTMLElement;
    const svgEl = el.querySelector('svg.aw-ra-profile') as SVGSVGElement;
    const climbPath = el.querySelector('.aw-ra-seg-climb') as SVGPathElement;
    const cruisePath = el.querySelector('.aw-ra-seg-cruise') as SVGPathElement;
    const reentryPath = el.querySelector('.aw-ra-seg-reentry') as SVGPathElement;
    const marker = el.querySelector('.aw-ra-marker') as SVGCircleElement;
    const savingsEl = el.querySelector('[data-role="savings"]') as HTMLElement;
    const liveEl = el.querySelector('.aw-ra-live') as HTMLElement;

    expect(svgEl.namespaceURI).toBe(SVG_NS);
    expect(climbPath.namespaceURI).toBe(SVG_NS);
    expect(cruisePath.namespaceURI).toBe(SVG_NS);
    expect(reentryPath.namespaceURI).toBe(SVG_NS);
    expect(climbPath.getAttribute('d')?.startsWith('M ')).toBe(true);
    expect(cruisePath.getAttribute('d')?.includes(' Q ')).toBe(true);
    expect(reentryPath.getAttribute('d')?.startsWith('M ')).toBe(true);
    expect(barEl.getAttribute('role')).toBe('meter');
    expect(barEl.getAttribute('aria-valuenow')).toBe('14200');
    expect(Number.parseFloat(pressTick.style.left)).toBeCloseTo(6.1, 1);
    expect(Number.parseFloat(vacTick.style.left)).toBeCloseTo(65.23, 1);
    expect(altEl.getAttribute('data-zone')).toBe('pressurized');
    expect(phaseEl.textContent).toBe('Climb');
    expect(savingsEl.hidden).toBe(true);
    expect(liveEl.textContent).toBe('Climb, 14.20 km ↑, Cabin Pressurized');

    const climbMarkerX = Number(marker.getAttribute('cx'));

    // Repeated tick inside same phase + atmosphere zone must not re-announce via aria-live.
    liveEl.textContent = '';
    sendRimAscender({
      active: true,
      phase: 'climb',
      altitudeM: 16_800,
      rimWallHeightM: 60_000,
      densityRatio: 0.14,
      climbSpeedMps: 185,
      comfortG: 1.4,
      coriolisGuidewayG: 0.17,
      tripProgress: 0.22,
    });
    expect(liveEl.textContent).toBe('');

    // Entering Vacuum Cruise triggers a fresh polite announcement, shifts marker right, and shows savings badge.
    sendRimAscender({
      active: true,
      phase: 'vacuum-cruise',
      altitudeM: 44_200,
      rimWallHeightM: 60_000,
      densityRatio: 0.004,
      skyTrackSpeedMps: 2_400,
      direction: 'anti-spin',
      comfortG: 0.82,
      coriolisGuidewayG: 0.11,
      vacuumSavingsPercent: 94.4,
      tripProgress: 0.5,
    });
    expect(altEl.getAttribute('data-zone')).toBe('vacuum');
    expect(altEl.textContent).toBe('44.20 km ═');
    expect(phaseEl.textContent).toBe('Vacuum Cruise');
    expect(savingsEl.hidden).toBe(false);
    expect(savingsEl.textContent).toBe('-94% drag E');
    expect(Number(marker.getAttribute('cx'))).toBeGreaterThan(climbMarkerX);
    expect(liveEl.textContent).toBe('Vacuum Cruise, 44.20 km ═, Vacuum');

    // Transition to Re-Entry updates badge, glyph & announcement.
    sendRimAscender({
      active: true,
      phase: 'reentry',
      altitudeM: 9_600,
      rimWallHeightM: 60_000,
      densityRatio: 0.32,
      climbSpeedMps: -210,
      comfortG: 2.35,
      coriolisGuidewayG: 0.24,
      vacuumSavingsPercent: 94.4,
      tripProgress: 0.85,
    });
    expect(phaseEl.textContent).toBe('Re-Entry');
    expect(altEl.textContent).toBe('9.60 km ↓');
    expect(liveEl.textContent).toBe('Re-Entry, 9.60 km ↓, Cabin Pressurized');

    // WCAG AA >= 4.5:1 contrast over bright white sky.
    const bgCss = getComputedStyle(el).backgroundColor;
    const fgCss = getComputedStyle(altEl).color;
    expect(contrastRatio(fgCss, bgCss)).toBeGreaterThanOrEqual(4.5);

    // Clean View hides the panel cleanly.
    const uiRoot = (root.querySelector('.aw-ui') ?? root) as HTMLElement;
    uiRoot.classList.add('aw-clean');
    expect(getComputedStyle(el).display).toBe('none');
    uiRoot.classList.remove('aw-clean');
    expect(getComputedStyle(el).display).not.toBe('none');

    // Rule-9 browser DOM update perf check (<= 0.05 ms real budget, 0.50 ms 10x cap).
    const N = 120;
    const m = await measureBudget(() => {
      for (let step = 0; step < N; step++) {
        const mod = step % 3;
        sendRimAscender({
          active: true,
          phase: mod === 0 ? 'climb' : mod === 1 ? 'vacuum-cruise' : 'reentry',
          altitudeM: mod === 1 ? 44_200 : 12_000 + (step % 10) * 1_500,
          rimWallHeightM: 60_000,
          densityRatio: mod === 1 ? 0.004 : 0.24,
          climbSpeedMps: mod === 2 ? -190 : 180,
          skyTrackSpeedMps: mod === 1 ? 2_400 : 0,
          comfortG: 1.1 + (step % 5) * 0.2,
          coriolisGuidewayG: 0.15,
          vacuumSavingsPercent: 94,
          tripProgress: (step % 10) / 10,
        });
      }
    });
    const perUpdateRawMs = m.ms / N;
    const perUpdateNormMs = m.normalisedMs / N;
    console.info(
      `[rim-ascender-ui browser] DOM update raw=${perUpdateRawMs.toFixed(4)}ms norm=${perUpdateNormMs.toFixed(4)}ms (runner ${m.runnerFactor.toFixed(2)}x, real budget <= 0.05ms, 10x cap 0.50ms)`,
    );
    // Real DOM update budget is <= 0.05 ms; Rule-9 10x shared-CI cap = 0.50 ms.
    expect(perUpdateNormMs).toBeLessThan(0.5);
  });

  it('refcounts head <style> across multiple mounts and cleans up completely on destroy()', () => {
    const hostA = document.createElement('div');
    const hostB = document.createElement('div');
    document.body.append(hostA, hostB);

    const handleA = mountRimAscenderPanel(hostA);
    const handleB = mountRimAscenderPanel(hostB);
    try {
      expect(document.head.querySelectorAll('style[data-aw-style="rim-ascender"]').length).toBe(0);

      handleA.applySnapshot({
        active: true,
        altitudeM: 12_000,
        densityRatio: 0.24,
      });
      handleB.applySnapshot({
        active: true,
        altitudeM: 44_000,
        densityRatio: 0.004,
      });
      expect(document.head.querySelectorAll('style[data-aw-style="rim-ascender"]').length).toBe(1);

      handleA.destroy();
      // Idempotent double-destroy must not decrement refcount twice.
      handleA.destroy();
      expect(hostA.hidden).toBe(true);
      expect(hostA.childElementCount).toBe(0);
      expect(document.head.querySelectorAll('style[data-aw-style="rim-ascender"]').length).toBe(1);

      handleB.destroy();
      expect(hostB.hidden).toBe(true);
      expect(hostB.childElementCount).toBe(0);
      expect(document.head.querySelectorAll('style[data-aw-style="rim-ascender"]').length).toBe(0);
    } finally {
      handleA.destroy();
      handleB.destroy();
      hostA.remove();
      hostB.remove();
    }
  });
});

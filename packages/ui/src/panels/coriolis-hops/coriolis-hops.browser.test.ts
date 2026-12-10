import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { discoverPanels } from '../../mount.ts';
import { mountFake } from '../../test-mount.ts';
import { mountCoriolisHopsPanel } from './panel.ts';
import {
  CORIOLIS_HOPS_EVENT,
  CORIOLIS_HOPS_READY_EVENT,
  type CoriolisHopsHudDetail,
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

function sendCoriolis(detail: CoriolisHopsHudDetail): void {
  document.dispatchEvent(new CustomEvent(CORIOLIS_HOPS_EVENT, { detail }));
}

describe('coriolis-hops gauge panel browser lifecycle, SVG arcs & a11y (#173)', () => {
  it('stays completely dormant (hidden, zero child DOM, zero head <style>) until activated', () => {
    const meta = discoverPanels().find((p) => p.id === 'coriolis-hops');
    expect(meta).toBeDefined();
    expect(meta?.area).toBe('bottom-left');
    expect(meta?.order).toBe(26);

    const { panel, ui } = mountFake();
    const el = panel('coriolis-hops');
    expect(el.hidden).toBe(true);
    expect(el.childElementCount).toBe(0);
    expect(document.head.querySelector('style[data-aw-style="coriolis-hops"]')).toBeNull();

    ui.update({ dayFraction: 0.35 });
    ui.flush();
    expect(el.hidden).toBe(true);
    expect(el.childElementCount).toBe(0);
    expect(document.head.querySelector('style[data-aw-style="coriolis-hops"]')).toBeNull();
  });

  it('dispatches CORIOLIS_HOPS_READY_EVENT on mount and applies an immediate replay snapshot (#959)', () => {
    let readyCount = 0;
    const onReady = () => {
      readyCount++;
      sendCoriolis({
        active: true,
        effectiveG: 0.42,
        nominalG: 1.0,
        tangentialSpeedMps: -420,
        spinSpeedMps: 1200,
        antiSpinHop: { apexM: 48.2, rangeM: 124 },
        spinwardHop: { apexM: 18.6, rangeM: 54.3 },
      });
    };
    document.addEventListener(CORIOLIS_HOPS_READY_EVENT, onReady);
    try {
      const { panel } = mountFake();
      const el = panel('coriolis-hops');
      expect(readyCount).toBe(1);
      expect(el.hidden).toBe(false);
      expect(el.getAttribute('role')).toBe('region');
      expect(el.querySelector('.aw-ch-gravity')?.textContent).toBe('0.42 g ↓');
      expect(el.querySelector('.aw-ch-badge')?.textContent).toBe('Anti-Spin Low-G');
      expect(el.querySelector('.aw-ch-speed')?.textContent).toBe('-420 m/s anti-spin · 35% v_spin');
      expect(el.querySelector('.aw-ch-compare')?.textContent).toBe(
        'Anti 48.2 m ↑ / 124 m · Spin 18.6 m ↑ / 54.3 m',
      );
    } finally {
      document.removeEventListener(CORIOLIS_HOPS_READY_EVENT, onReady);
    }
  });

  it('renders SVG arcs via SVG namespace, updates regimes & airborne marker, throttles aria-live, hides in Clean View, meets WCAG AA, and stays inside Rule-9 budget', async () => {
    const { panel, root } = mountFake();
    const el = panel('coriolis-hops');

    sendCoriolis({
      active: true,
      effectiveG: 0.08,
      nominalG: 1.0,
      tangentialSpeedMps: -860,
      spinSpeedMps: 1200,
      airborne: true,
      hopProgress: 0.5,
      hopDirection: 'anti-spin',
      antiSpinHop: { apexM: 75, rangeM: 210 },
      spinwardHop: { apexM: 14, rangeM: 42 },
    });

    const gravityEl = el.querySelector('.aw-ch-gravity') as HTMLElement;
    const badgeEl = el.querySelector('.aw-ch-badge') as HTMLElement;
    const barEl = el.querySelector('.aw-ch-bar') as HTMLElement;
    const svgEl = el.querySelector('svg.aw-ch-arc') as SVGSVGElement;
    const antiPath = el.querySelector('.aw-ch-arc-anti') as SVGPathElement;
    const spinPath = el.querySelector('.aw-ch-arc-spin') as SVGPathElement;
    const marker = el.querySelector('.aw-ch-marker') as SVGCircleElement;
    const liveEl = el.querySelector('.aw-ch-live') as HTMLElement;

    expect(svgEl.namespaceURI).toBe(SVG_NS);
    expect(antiPath.namespaceURI).toBe(SVG_NS);
    expect(antiPath.getAttribute('d')?.startsWith('M ')).toBe(true);
    expect(spinPath.getAttribute('d')?.startsWith('M ')).toBe(true);
    expect(marker.getAttribute('visibility')).toBe('visible');
    expect(gravityEl.getAttribute('data-regime')).toBe('float');
    expect(badgeEl.textContent).toBe('Anti-Spin Float · Hop');
    expect(barEl.getAttribute('role')).toBe('meter');
    expect(barEl.getAttribute('aria-valuenow')).toBe('0.08');
    expect(liveEl.textContent).toBe('Anti-Spin Float, 0.08 g ↓, airborne hop');

    // Repeated tick inside same regime + airborne state must not re-announce via aria-live.
    liveEl.textContent = '';
    sendCoriolis({
      active: true,
      effectiveG: 0.09,
      nominalG: 1.0,
      tangentialSpeedMps: -850,
      spinSpeedMps: 1200,
      airborne: true,
      hopProgress: 0.65,
      hopDirection: 'anti-spin',
      antiSpinHop: { apexM: 75, rangeM: 210 },
      spinwardHop: { apexM: 14, rangeM: 42 },
    });
    expect(liveEl.textContent).toBe('');

    // Transition to grounded Spinward High-Grip triggers a fresh polite announcement and hides airborne marker.
    sendCoriolis({
      active: true,
      effectiveG: 1.72,
      nominalG: 1.0,
      tangentialSpeedMps: 375,
      spinSpeedMps: 1200,
      airborne: false,
      antiSpinHop: { apexM: 75, rangeM: 210 },
      spinwardHop: { apexM: 14, rangeM: 42 },
    });
    expect(gravityEl.getAttribute('data-regime')).toBe('high-grip');
    expect(gravityEl.textContent).toBe('1.72 g ↑');
    expect(marker.getAttribute('visibility')).toBe('hidden');
    expect(liveEl.textContent).toBe('Spinward High-Grip, 1.72 g ↑');

    // WCAG AA >= 4.5:1 contrast over bright white sky.
    const bgCss = getComputedStyle(el).backgroundColor;
    const fgCss = getComputedStyle(gravityEl).color;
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
        sendCoriolis({
          active: true,
          effectiveG: 0.4 + (step % 10) * 0.15,
          nominalG: 1.0,
          tangentialSpeedMps: -300 + (step % 10) * 80,
          spinSpeedMps: 1200,
          airborne: step % 2 === 0,
          hopProgress: (step % 10) / 10,
          hopDirection: step % 2 === 0 ? 'anti-spin' : 'spinward',
          antiSpinHop: { apexM: 52, rangeM: 140 },
          spinwardHop: { apexM: 19, rangeM: 55 },
        });
      }
    });
    const perUpdateRawMs = m.ms / N;
    const perUpdateNormMs = m.normalisedMs / N;
    console.info(
      `[coriolis-hops-ui browser] DOM update raw=${perUpdateRawMs.toFixed(4)}ms norm=${perUpdateNormMs.toFixed(4)}ms (runner ${m.runnerFactor.toFixed(2)}x, real budget <= 0.05ms, 10x cap 0.50ms)`,
    );
    // Real DOM update budget is <= 0.05 ms; Rule-9 10x shared-CI cap = 0.50 ms.
    expect(perUpdateNormMs).toBeLessThan(0.5);
  });

  it('refcounts head <style> across multiple mounts and cleans up completely on destroy()', () => {
    const hostA = document.createElement('div');
    const hostB = document.createElement('div');
    document.body.append(hostA, hostB);

    const handleA = mountCoriolisHopsPanel(hostA);
    const handleB = mountCoriolisHopsPanel(hostB);
    try {
      expect(document.head.querySelectorAll('style[data-aw-style="coriolis-hops"]').length).toBe(0);

      handleA.applySnapshot({
        active: true,
        effectiveG: 0.72,
        tangentialSpeedMps: -180,
        spinSpeedMps: 1200,
      });
      handleB.applySnapshot({
        active: true,
        effectiveG: 1.25,
        tangentialSpeedMps: 150,
        spinSpeedMps: 1200,
      });
      expect(document.head.querySelectorAll('style[data-aw-style="coriolis-hops"]').length).toBe(1);

      handleA.destroy();
      // Idempotent double-destroy must not decrement refcount twice.
      handleA.destroy();
      expect(hostA.hidden).toBe(true);
      expect(hostA.childElementCount).toBe(0);
      expect(document.head.querySelectorAll('style[data-aw-style="coriolis-hops"]').length).toBe(1);

      handleB.destroy();
      expect(hostB.hidden).toBe(true);
      expect(hostB.childElementCount).toBe(0);
      expect(document.head.querySelectorAll('style[data-aw-style="coriolis-hops"]').length).toBe(0);
    } finally {
      handleA.destroy();
      handleB.destroy();
      hostA.remove();
      hostB.remove();
    }
  });
});

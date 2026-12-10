import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { discoverPanels } from '../../mount.ts';
import { mountFake } from '../../test-mount.ts';
import { mountHydroSkimmerPanel } from './panel.ts';
import {
  HYDRO_SKIMMER_EVENT,
  HYDRO_SKIMMER_READY_EVENT,
  type HydroSkimmerHudDetail,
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

function sendHydroSkimmer(detail: HydroSkimmerHudDetail): void {
  document.dispatchEvent(new CustomEvent(HYDRO_SKIMMER_EVENT, { detail }));
}

describe('hydro-skimmer lift gauge & cascade launch panel browser lifecycle (#173)', () => {
  it('stays completely dormant (hidden, zero child DOM, zero head <style>) until activated', () => {
    const meta = discoverPanels().find((p) => p.id === 'hydro-skimmer');
    expect(meta).toBeDefined();
    expect(meta?.area).toBe('bottom-left');
    expect(meta?.order).toBe(28);

    const { panel, ui } = mountFake();
    const el = panel('hydro-skimmer');
    expect(el.hidden).toBe(true);
    expect(el.childElementCount).toBe(0);
    expect(document.head.querySelector('style[data-aw-style="hydro-skimmer"]')).toBeNull();

    ui.update({ dayFraction: 0.45 });
    ui.flush();
    expect(el.hidden).toBe(true);
    expect(el.childElementCount).toBe(0);
    expect(document.head.querySelector('style[data-aw-style="hydro-skimmer"]')).toBeNull();
  });

  it('dispatches HYDRO_SKIMMER_READY_EVENT on mount and applies an immediate replay snapshot (#959)', () => {
    let readyCount = 0;
    const onReady = () => {
      readyCount++;
      sendHydroSkimmer({
        active: true,
        groundSpeedMps: 24.5,
        waterRelativeSpeedMps: 20.3,
        currentSpeedMps: 4.2,
        foilTakeoffSpeedMps: 7.4,
        foilFraction: 0.96,
        foilDragDropRatio: 0.18,
        gRatio: 0.82,
        coriolisBankG: 0.14,
        cascadeUpdraftMps: 6.5,
        gliderHandoffReady: true,
        direction: 'anti-spin',
      });
    };
    document.addEventListener(HYDRO_SKIMMER_READY_EVENT, onReady);
    try {
      const { panel } = mountFake();
      const el = panel('hydro-skimmer');
      expect(readyCount).toBe(1);
      expect(el.hidden).toBe(false);
      expect(el.getAttribute('role')).toBe('region');
      expect(el.querySelector('.aw-hs-speed')?.textContent).toBe('24.5 m/s ⇪');
      expect(el.querySelector('.aw-hs-regime')?.textContent).toBe('Foil-Borne');
      expect(el.querySelector('.aw-hs-drag')?.textContent).toBe('Takeoff 7.4 m/s · -82% drag');
      expect(el.querySelector('.aw-hs-current')?.textContent).toBe(
        'River +4.2 m/s · 0.14 g Cor · 0.82× g anti-spin',
      );
      expect(el.querySelector('[data-role="handoff"]')?.textContent).toBe(
        '↑ Cascade Launch +6.5 m/s',
      );
    } finally {
      document.removeEventListener(HYDRO_SKIMMER_READY_EVENT, onReady);
    }
  });

  it('renders SVG foil profile via SVG_NS, updates regimes & cavitation suppression, throttles aria-live, hides in Clean View, meets WCAG AA, and stays inside Rule-9 budget', async () => {
    const { panel, root } = mountFake();
    const el = panel('hydro-skimmer');

    sendHydroSkimmer({
      active: true,
      groundSpeedMps: 7.2,
      waterRelativeSpeedMps: 6.0,
      currentSpeedMps: 1.2,
      foilTakeoffSpeedMps: 8.6,
      foilFraction: 0.4,
      rideHeightM: 0.35,
      coriolisBankG: 0.04,
      gliderHandoffReady: false,
    });

    const speedEl = el.querySelector('.aw-hs-speed') as HTMLElement;
    const regimeEl = el.querySelector('.aw-hs-regime') as HTMLElement;
    const barEl = el.querySelector('.aw-hs-bar') as HTMLElement;
    const takeoffTick = el.querySelector('[data-threshold="takeoff"]') as HTMLElement;
    const cavTick = el.querySelector('[data-threshold="cavitation"]') as HTMLElement;
    const svgEl = el.querySelector('svg.aw-hs-profile') as SVGSVGElement;
    const wavePath = el.querySelector('.aw-hs-wave') as SVGPathElement;
    const strutPath = el.querySelector('.aw-hs-strut') as SVGPathElement;
    const hullPath = el.querySelector('.aw-hs-hull') as SVGPathElement;
    const badgeEl = el.querySelector('[data-role="handoff"]') as HTMLElement;
    const liveEl = el.querySelector('.aw-hs-live') as HTMLElement;

    expect(svgEl.namespaceURI).toBe(SVG_NS);
    expect(wavePath.namespaceURI).toBe(SVG_NS);
    expect(strutPath.namespaceURI).toBe(SVG_NS);
    expect(hullPath.namespaceURI).toBe(SVG_NS);
    expect(wavePath.getAttribute('d')?.startsWith('M ')).toBe(true);
    expect(hullPath.getAttribute('d')?.endsWith('Z')).toBe(true);
    expect(barEl.getAttribute('role')).toBe('meter');
    expect(barEl.getAttribute('aria-valuenow')).toBe('6.0');
    expect(Number.parseFloat(takeoffTick.style.left)).toBeGreaterThan(10);
    expect(Number.parseFloat(cavTick.style.left)).toBeGreaterThan(
      Number.parseFloat(takeoffTick.style.left),
    );
    expect(speedEl.getAttribute('data-regime')).toBe('planing');
    expect(regimeEl.textContent).toBe('Planing');
    expect(badgeEl.hidden).toBe(true);
    expect(liveEl.textContent).toBe('Planing, 7.2 m/s ↗');

    // Repeated tick inside same regime + non-launch state must not re-announce via aria-live.
    liveEl.textContent = '';
    sendHydroSkimmer({
      active: true,
      groundSpeedMps: 7.5,
      waterRelativeSpeedMps: 6.3,
      currentSpeedMps: 1.2,
      foilTakeoffSpeedMps: 8.6,
      foilFraction: 0.46,
      rideHeightM: 0.4,
      coriolisBankG: 0.05,
      gliderHandoffReady: false,
    });
    expect(liveEl.textContent).toBe('');

    // Entering Foil-Borne with cascade launch ready shows badge and announces transition.
    sendHydroSkimmer({
      active: true,
      groundSpeedMps: 26.0,
      waterRelativeSpeedMps: 22.0,
      currentSpeedMps: 4.0,
      foilTakeoffSpeedMps: 7.4,
      foilFraction: 0.98,
      foilDragDropRatio: 0.16,
      rideHeightM: 0.96,
      coriolisBankG: 0.15,
      cascadeUpdraftMps: 5.2,
      gliderHandoffReady: true,
    });
    expect(speedEl.getAttribute('data-regime')).toBe('foil-borne');
    expect(regimeEl.textContent).toBe('Foil-Borne');
    expect(badgeEl.hidden).toBe(false);
    expect(badgeEl.getAttribute('data-kind')).toBe('handoff');
    expect(badgeEl.textContent).toBe('↑ Cascade Launch +5.2 m/s');
    expect(liveEl.textContent).toBe('Foil-Borne, 26.0 m/s ⇪, cascade glider launch ready');

    // Cavitation strictly suppresses glider launch handoff and switches badge to warning.
    sendHydroSkimmer({
      active: true,
      groundSpeedMps: 42.0,
      waterRelativeSpeedMps: 40.5,
      currentSpeedMps: 1.5,
      foilTakeoffSpeedMps: 8.6,
      cavitationSpeedMps: 38.0,
      cavitating: true,
      cascadeUpdraftMps: 7.0,
      gliderHandoffReady: true,
    });
    expect(speedEl.getAttribute('data-regime')).toBe('cavitating');
    expect(regimeEl.textContent).toBe('Cavitating');
    expect(badgeEl.hidden).toBe(false);
    expect(badgeEl.getAttribute('data-kind')).toBe('warning');
    expect(badgeEl.textContent).toBe('⚠ Cavitation');
    expect(liveEl.textContent).toBe('Cavitating, 42.0 m/s ⚠');

    // WCAG AA >= 4.5:1 contrast over bright white sky.
    const bgCss = getComputedStyle(el).backgroundColor;
    const fgCss = getComputedStyle(speedEl).color;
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
        const mod = step % 4;
        sendHydroSkimmer({
          active: true,
          groundSpeedMps: mod === 0 ? 4.5 : mod === 1 ? 7.5 : mod === 2 ? 24.5 : 41.0,
          waterRelativeSpeedMps: mod === 0 ? 3.5 : mod === 1 ? 6.5 : mod === 2 ? 20.5 : 39.5,
          currentSpeedMps: 3.5,
          foilTakeoffSpeedMps: 7.4,
          cavitationSpeedMps: 38.0,
          foilFraction: mod === 0 ? 0.05 : mod === 1 ? 0.45 : 0.96,
          foilDragDropRatio: mod >= 2 ? 0.18 : 0.82,
          rideHeightM: mod >= 2 ? 0.92 : 0.2,
          coriolisBankG: 0.14,
          cavitating: mod === 3,
          cascadeUpdraftMps: mod === 2 ? 5.8 : 0,
          gliderHandoffReady: mod === 2,
          direction: 'anti-spin',
        });
      }
    });
    const perUpdateRawMs = m.ms / N;
    const perUpdateNormMs = m.normalisedMs / N;
    console.info(
      `[hydro-skimmer-ui browser] DOM update raw=${perUpdateRawMs.toFixed(4)}ms norm=${perUpdateNormMs.toFixed(4)}ms (runner ${m.runnerFactor.toFixed(2)}x, real budget <= 0.05ms, 10x cap 0.50ms)`,
    );
    // Real DOM update budget is <= 0.05 ms; Rule-9 10x shared-CI cap = 0.50 ms.
    expect(perUpdateNormMs).toBeLessThan(0.5);
  });

  it('refcounts head <style> across multiple mounts and cleans up completely on destroy()', () => {
    const hostA = document.createElement('div');
    const hostB = document.createElement('div');
    document.body.append(hostA, hostB);

    const handleA = mountHydroSkimmerPanel(hostA);
    const handleB = mountHydroSkimmerPanel(hostB);
    try {
      expect(document.head.querySelectorAll('style[data-aw-style="hydro-skimmer"]').length).toBe(0);

      handleA.applySnapshot({ active: true, groundSpeedMps: 18.0 });
      handleB.applySnapshot({ active: true, groundSpeedMps: 26.0 });
      expect(document.head.querySelectorAll('style[data-aw-style="hydro-skimmer"]').length).toBe(1);

      handleA.destroy();
      // Idempotent double-destroy must not decrement refcount twice.
      handleA.destroy();
      expect(hostA.hidden).toBe(true);
      expect(hostA.childElementCount).toBe(0);
      expect(document.head.querySelectorAll('style[data-aw-style="hydro-skimmer"]').length).toBe(1);

      handleB.destroy();
      expect(hostB.hidden).toBe(true);
      expect(hostB.childElementCount).toBe(0);
      expect(document.head.querySelectorAll('style[data-aw-style="hydro-skimmer"]').length).toBe(0);
    } finally {
      handleA.destroy();
      handleB.destroy();
      hostA.remove();
      hostB.remove();
    }
  });
});

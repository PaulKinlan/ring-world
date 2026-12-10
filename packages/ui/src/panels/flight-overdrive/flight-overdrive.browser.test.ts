// Real Chromium DOM, WCAG 2.2 AA contrast (0.0722 blue weight), layout non-overlap,
// reducedMotion calm mode, Clean View, and Rule-9 budget tests for flight-overdrive HUD.
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { discoverPanels } from '../../mount.ts';
import { mountFake } from '../../test-mount.ts';
import { fakeState } from '../../testing.ts';
import { defaultCraftTelemetry } from '../craft/format.ts';
import {
  FLIGHT_OVERDRIVE_EVENT,
  FLIGHT_OVERDRIVE_READY_EVENT,
  type FlightOverdriveHudDetail,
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
  const cr = br * ba + 255 * (1 - ba);
  const cg = bg * ba + 255 * (1 - ba);
  const cb = bb * ba + 255 * (1 - ba);
  const l1 = relLuminance(fr, fg, fb);
  const l2 = relLuminance(cr, cg, cb);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function rectsOverlap(a: DOMRect, b: DOMRect): boolean {
  return (
    a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1
  );
}

function sendOverdrive(detail: FlightOverdriveHudDetail): void {
  document.dispatchEvent(new CustomEvent(FLIGHT_OVERDRIVE_EVENT, { detail }));
}

describe('flight-overdrive HUD panel (Chromium)', () => {
  it('stays completely dormant (hidden, zero child DOM) until activated by FLIGHT_OVERDRIVE_EVENT', () => {
    const meta = discoverPanels().find((p) => p.id === 'flight-overdrive');
    expect(meta).toBeDefined();
    expect(meta?.area).toBe('bottom-right');
    expect(meta?.order).toBe(2);

    const { panel, ui } = mountFake();
    const el = panel('flight-overdrive');
    expect(el.hidden).toBe(true);
    expect(el.childElementCount).toBe(0);

    ui.update({ dayFraction: 0.35 });
    ui.flush();
    expect(el.hidden).toBe(true);
    expect(el.childElementCount).toBe(0);
  });

  it('dispatches FLIGHT_OVERDRIVE_READY_EVENT on mount and applies replay snapshots', () => {
    let readyCount = 0;
    const onReady = () => {
      readyCount += 1;
      sendOverdrive({
        active: true,
        tier: 'ship',
        speedMps: 520,
        machRatio: 1.54,
        overdriveTier: 2,
        heat: 0.45,
        energy: 0.72,
        boostEffective: true,
        activeManeuver: 'thermal-slingshot',
        gLoad: 2.3,
        comboMultiplier: 5,
        comboScore: 6_250,
        bestScore: 12_800,
        comboTimerFrac: 0.8,
        lastComboEvent: 'thermal-slingshot',
      });
    };
    document.addEventListener(FLIGHT_OVERDRIVE_READY_EVENT, onReady);
    try {
      const { panel } = mountFake();
      const el = panel('flight-overdrive');
      expect(readyCount).toBe(1);
      expect(el.hidden).toBe(false);
      expect(el.querySelector('.aw-fo-mach')?.textContent).toBe('M 1.54 · SUPERSONIC');
      expect(el.querySelector('.aw-fo-speed')?.textContent).toBe('SHIP · 520 m/s · 2.3 G');
      expect(el.querySelector('.aw-fo-maneuver')?.textContent).toBe('THERMAL SLINGSHOT');
      expect(el.querySelector('.aw-fo-combo-mult')?.textContent).toBe('5x');
      expect(el.querySelector('.aw-fo-combo-score')?.textContent).toBe('6,250');
    } finally {
      document.removeEventListener(FLIGHT_OVERDRIVE_READY_EVENT, onReady);
    }
  });

  it('renders overheat vent, reducedMotion calm mode, WCAG AA contrast, zero-overlap at 1280x720, Clean View, and passes Rule-9 budget', async () => {
    await page.viewport(1280, 720);
    const { panel, ui } = mountFake({
      initial: fakeState({
        craft: {
          ...defaultCraftTelemetry('ship', false),
          mounted: true,
          speedMps: 680,
          velS: 680,
          altAglM: 22,
          energy: 0.65,
          airDensity: 0.9,
          effectiveG: 1.2,
        },
      }),
      setCraftTier: () => {},
      setCraftReducedMotion: () => {},
    });
    ui.flush();

    const el = panel('flight-overdrive');
    const compassEl = panel('compass');
    const craftEl = panel('craft');

    sendOverdrive({
      active: true,
      tier: 'ship',
      speedMps: 880,
      machRatio: 2.58,
      overdriveTier: 3,
      heat: 0.88,
      energy: 0.62,
      boostEffective: true,
      activeManeuver: 'barrel-roll',
      evadeActive: true,
      gLoad: 2.4,
      comboMultiplier: 8,
      comboScore: 18_400,
      bestScore: 24_900,
      comboTimerFrac: 0.65,
      lastComboEvent: 'boost-gate',
      reducedMotion: true,
    });

    expect(el.hidden).toBe(false);
    expect(el.getAttribute('data-reduced-motion')).toBe('true');
    expect(el.getAttribute('data-overdrive')).toBe('3');
    expect(el.querySelector('.aw-fo-mach')?.textContent).toBe('M 2.58 · OVERDRIVE');
    expect(el.querySelector('.aw-fo-maneuver')?.textContent).toBe('BARREL ROLL · EVADE');
    expect(el.querySelector('.aw-fo-combo-mult')?.textContent).toBe('8x');

    const liveEl = el.querySelector<HTMLElement>('.aw-fo-live') as HTMLElement;
    const firstAnnounce = liveEl.textContent;
    expect(firstAnnounce).toContain('Combo 8x');

    // Same discrete state with tweaked speed must NOT spam aria-live.
    sendOverdrive({
      active: true,
      tier: 'ship',
      speedMps: 892,
      machRatio: 2.62,
      overdriveTier: 3,
      heat: 0.9,
      energy: 0.6,
      boostEffective: true,
      activeManeuver: 'barrel-roll',
      evadeActive: true,
      gLoad: 2.4,
      comboMultiplier: 8,
      comboScore: 18_400,
      bestScore: 24_900,
      comboTimerFrac: 0.6,
      lastComboEvent: 'boost-gate',
      reducedMotion: true,
    });
    expect(liveEl.textContent).toBe(firstAnnounce);

    // Real computed-style WCAG 2.2 AA contrast >= 4.5:1 (exact 0.0722 blue weight).
    const panelBg = getComputedStyle(el).backgroundColor;
    for (const sel of [
      '.aw-fo-mach',
      '.aw-fo-speed',
      '.aw-fo-label',
      '.aw-fo-val',
      '.aw-fo-combo-score',
    ]) {
      const node = el.querySelector<HTMLElement>(sel);
      expect(node).not.toBeNull();
      if (node) {
        expect(contrastRatio(getComputedStyle(node).color, panelBg), sel).toBeGreaterThanOrEqual(
          4.5,
        );
      }
    }
    const comboBadge = el.querySelector<HTMLElement>('.aw-fo-combo-mult') as HTMLElement;
    expect(
      contrastRatio(
        getComputedStyle(comboBadge).color,
        getComputedStyle(comboBadge).backgroundColor,
      ),
    ).toBeGreaterThanOrEqual(4.5);

    // Zero-overlap verification at 1280x720 with COMPASS, craft, simulated soaring-hud (bottom-center)
    // and ring-minimap (top: 170px; right: 14px).
    const simSoaring = document.createElement('div');
    simSoaring.style.cssText =
      'position:fixed;left:50%;bottom:14px;transform:translateX(-50%);width:220px;height:44px;';
    const simMinimap = document.createElement('div');
    simMinimap.style.cssText = 'position:fixed;top:170px;right:14px;width:156px;height:156px;';
    document.body.append(simSoaring, simMinimap);
    try {
      const foRect = el.getBoundingClientRect();
      expect(foRect.width).toBeGreaterThan(100);
      expect(foRect.height).toBeGreaterThan(60);
      expect(rectsOverlap(foRect, compassEl.getBoundingClientRect())).toBe(false);
      expect(rectsOverlap(foRect, craftEl.getBoundingClientRect())).toBe(false);
      expect(rectsOverlap(foRect, simSoaring.getBoundingClientRect())).toBe(false);
      expect(rectsOverlap(foRect, simMinimap.getBoundingClientRect())).toBe(false);
    } finally {
      simSoaring.remove();
      simMinimap.remove();
    }

    // Overheat state renders VENTING label and announces transition.
    sendOverdrive({
      active: true,
      tier: 'ship',
      speedMps: 310,
      machRatio: 0.91,
      overdriveTier: 0,
      heat: 0.72,
      energy: 0.25,
      overheated: true,
      ventProgress: 0.43,
      boostEffective: false,
      activeManeuver: 'none',
    });
    expect(el.getAttribute('data-overheated')).toBe('true');
    expect(liveEl.textContent).toContain('Thermal overheat venting');

    // Clean View hides the panel cleanly.
    ui.toggleCleanView?.(true);
    expect(getComputedStyle(el).display).toBe('none');
    ui.toggleCleanView?.(false);
    expect(getComputedStyle(el).display).not.toBe('none');

    // Rule-9 10x DOM update budget (real budget 1.5 ms per 60 updates -> CI cap 15.0 ms).
    let tick = 0;
    const budget = await measureBudget(
      () => {
        for (let i = 0; i < 60; i++) {
          tick += 1;
          sendOverdrive({
            active: true,
            tier: 'ship',
            speedMps: 400 + (tick % 300),
            machRatio: 1.1 + (tick % 20) * 0.05,
            overdriveTier: 2,
            heat: (tick % 90) / 100,
            energy: 1 - (tick % 80) / 100,
            boostEffective: true,
            activeManeuver: 'none',
            comboMultiplier: 4,
            comboScore: 1000 + tick * 10,
            bestScore: 5000,
            comboTimerFrac: 0.7,
            lastComboEvent: 'canyon-skim',
          });
        }
      },
      { rounds: 5, warmups: 2, pauseMs: 10 },
    );
    console.log(
      `flight-overdrive HUD (60 updates): ${budget.normalisedMs.toFixed(3)} ms after runner factor ${budget.runnerFactor.toFixed(2)} (real budget 1.5 ms)`,
    );
    expect(budget.normalisedMs).toBeLessThan(15.0);

    // Idempotent destroy restores dormant state.
    ui.destroy();
    ui.destroy();
    expect(el.hidden).toBe(true);
    expect(el.childElementCount).toBe(0);
  });
});

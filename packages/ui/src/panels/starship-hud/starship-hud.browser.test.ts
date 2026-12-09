// Real Chromium DOM, WCAG 2.2 AA contrast (0.0722 blue weight), layout non-overlap,
// Escape/ARIA/focus guards, Clean View, and Rule-9 CPU budget tests for starship-hud.
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { discoverPanels } from '../../mount.ts';
import { mountFake } from '../../test-mount.ts';
import { fakeState } from '../../testing.ts';
import { STARSHIP_HUD_EVENT, STARSHIP_HUD_READY_EVENT, type StarshipHudDetail } from './types.ts';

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

function sendHud(detail: StarshipHudDetail): void {
  document.dispatchEvent(new CustomEvent(STARSHIP_HUD_EVENT, { detail }));
}

describe('starship-hud panel (Chromium)', () => {
  it('stays completely dormant (hidden, zero child DOM, zero injected style) until STARSHIP_HUD_EVENT', () => {
    const meta = discoverPanels().find((p) => p.id === 'starship-hud');
    expect(meta).toBeDefined();

    const { panel, ui } = mountFake();
    const el = panel('starship-hud');
    expect(el.hidden).toBe(true);
    expect(el.childElementCount).toBe(0);
    expect(document.querySelector('[data-aw-panel-style="starship-hud"]')).toBeNull();

    ui.update({ dayFraction: 0.42 });
    ui.flush();
    expect(el.hidden).toBe(true);
    expect(el.childElementCount).toBe(0);
    ui.destroy();
  });

  it('dispatches STARSHIP_HUD_READY_EVENT on mount and applies replay telemetry', () => {
    let readyCount = 0;
    const onReady = () => {
      readyCount += 1;
      sendHud({
        active: true,
        docking: {
          phase: 'aligned',
          padLabel: 'SPIRE PAD 02',
          padDistanceM: 148,
          lateralOffsetM: 0.2,
          verticalSlopeErrorM: 1.5,
          flareAltitudeM: 8.4,
          alignment01: 0.94,
        },
        race: {
          active: true,
          trackLabel: 'ARCH CIRCUIT',
          lap: 2,
          totalLaps: 3,
          gate: 5,
          totalGates: 12,
          elapsedMs: 42_380,
          lastSplitMs: 11_240,
          ghostDeltaMs: -420,
          bestLapMs: 38_100,
        },
      });
    };
    document.addEventListener(STARSHIP_HUD_READY_EVENT, onReady);
    try {
      const { panel, ui } = mountFake();
      const el = panel('starship-hud');
      expect(readyCount).toBe(1);
      expect(el.hidden).toBe(false);
      expect(el.querySelector('.aw-sh-pad-name')?.textContent).toBe('SPIRE PAD 02');
      expect(el.querySelector('.aw-sh-badge')?.textContent).toBe('GLIDE LOCKED');
      expect(el.querySelector('.aw-sh-align')?.textContent).toBe('ALIGN 94% · CENTER');
      expect(el.querySelector('.aw-sh-flare')?.textContent).toBe('FLARE 8.4 m');
      expect(el.querySelector('.aw-sh-clock')?.textContent).toBe('00:42.38');
      expect(el.querySelector('.aw-sh-delta')?.textContent).toBe('-0.42s AHEAD');
      expect(el.querySelector('.aw-sh-race .aw-sh-pad-name')?.textContent).toBe(
        'GATE 5/12 · LAP 2/3',
      );
      ui.destroy();
    } finally {
      document.removeEventListener(STARSHIP_HUD_READY_EVENT, onReady);
    }
  });

  it('enforces WCAG 2.2 AA contrast, zero-overlap at 1280x720, Escape/ARIA/focus guards, Clean View, and Rule-9 budget', async () => {
    await page.viewport(1280, 720);
    const { panel, ui } = mountFake({
      initial: fakeState({}),
    });
    ui.flush();

    const el = panel('starship-hud');
    const compassEl = panel('compass');
    const craftEl = panel('craft');
    const pickerEl = panel('ring-picker');
    const surveyEl = panel('survey-readout');

    sendHud({
      active: true,
      reducedMotion: true,
      docking: {
        phase: 'flare',
        padLabel: 'HIGHLAND PAD',
        padDistanceM: 32,
        lateralOffsetM: 0.1,
        verticalSlopeErrorM: 0,
        flareAltitudeM: 4.5,
        alignment01: 0.98,
        locked: false,
      },
      race: {
        active: true,
        trackLabel: 'SCRITH CANYON',
        lap: 1,
        totalLaps: 3,
        gate: 3,
        totalGates: 10,
        elapsedMs: 18_420,
        lastSplitMs: 6_120,
        ghostDeltaMs: 180,
        bestLapMs: 52_000,
      },
    });

    expect(el.hidden).toBe(false);
    expect(el.getAttribute('role')).toBe('region');
    expect(el.getAttribute('data-reduced-motion')).toBe('true');

    // Discrete aria-live announcements must not spam on clock ticks when discrete state is unchanged.
    const liveEl = el.querySelector<HTMLElement>('.aw-sh-live') as HTMLElement;
    const firstLive = liveEl.textContent;
    expect(firstLive).toContain('HIGHLAND PAD: FLARE CAPTURE');

    sendHud({
      active: true,
      reducedMotion: true,
      docking: {
        phase: 'flare',
        padLabel: 'HIGHLAND PAD',
        padDistanceM: 29,
        lateralOffsetM: 0.2,
        flareAltitudeM: 4.1,
        alignment01: 0.97,
      },
      race: {
        active: true,
        trackLabel: 'SCRITH CANYON',
        lap: 1,
        totalLaps: 3,
        gate: 3,
        totalGates: 10,
        elapsedMs: 19_050,
        lastSplitMs: 6_120,
        ghostDeltaMs: 210,
        bestLapMs: 52_000,
      },
    });
    expect(liveEl.textContent).toBe(firstLive);

    // Real computed-style WCAG 2.2 AA contrast >= 4.5:1 (0.0722 blue weight).
    const panelBg = getComputedStyle(el).backgroundColor;
    for (const sel of [
      '.aw-sh-title',
      '.aw-sh-pad-name',
      '.aw-sh-align',
      '.aw-sh-flare',
      '.aw-sh-clock',
    ]) {
      const node = el.querySelector<HTMLElement>(sel);
      expect(node).not.toBeNull();
      if (node) {
        expect(contrastRatio(getComputedStyle(node).color, panelBg), sel).toBeGreaterThanOrEqual(
          4.5,
        );
      }
    }
    for (const badgeSel of ['.aw-sh-badge', '.aw-sh-delta']) {
      const badge = el.querySelector<HTMLElement>(badgeSel) as HTMLElement;
      expect(
        contrastRatio(getComputedStyle(badge).color, getComputedStyle(badge).backgroundColor),
        badgeSel,
      ).toBeGreaterThanOrEqual(4.5);
    }

    // Zero overlap at 1280x720 with standard panels & simulated bottom-center flight-overdrive.
    const simOverdrive = document.createElement('div');
    simOverdrive.style.cssText =
      'position:fixed;left:50%;bottom:108px;transform:translateX(-50%);width:260px;height:120px;';
    document.body.append(simOverdrive);
    try {
      const r = el.getBoundingClientRect();
      expect(r.width).toBeGreaterThan(100);
      expect(r.height).toBeGreaterThan(60);
      expect(rectsOverlap(r, compassEl.getBoundingClientRect())).toBe(false);
      expect(rectsOverlap(r, craftEl.getBoundingClientRect())).toBe(false);
      expect(rectsOverlap(r, pickerEl.getBoundingClientRect())).toBe(false);
      expect(rectsOverlap(r, surveyEl.getBoundingClientRect())).toBe(false);
      expect(rectsOverlap(r, simOverdrive.getBoundingClientRect())).toBe(false);
    } finally {
      simOverdrive.remove();
    }

    // Clean View (#5106) hides panel cleanly.
    ui.toggleCleanView?.(true);
    expect(getComputedStyle(el).display).toBe('none');
    ui.toggleCleanView?.(false);
    expect(getComputedStyle(el).display).not.toBe('none');

    // Escape key while focused inside starship-hud hides cleanly and releases focus.
    const dismissBtn = el.querySelector<HTMLButtonElement>('.aw-sh-dismiss') as HTMLButtonElement;
    dismissBtn.focus();
    expect(document.activeElement).toBe(dismissBtn);
    dismissBtn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(el.hidden).toBe(true);
    expect(document.activeElement).not.toBe(dismissBtn);

    // forceShow re-opens after user dismiss.
    sendHud({
      active: true,
      forceShow: true,
      docking: { phase: 'approach', padDistanceM: 420, alignment01: 0.7 },
    });
    expect(el.hidden).toBe(false);

    // Rule-9 10x DOM update budget (real budget 1.5 ms per 60 updates -> CI cap 15.0 ms).
    let tick = 0;
    const budget = await measureBudget(
      () => {
        for (let i = 0; i < 60; i++) {
          tick += 1;
          sendHud({
            active: true,
            docking: {
              phase: 'approach',
              padDistanceM: Math.max(10, 400 - tick * 3),
              lateralOffsetM: (tick % 10) - 5,
              verticalSlopeErrorM: (tick % 6) - 3,
              flareAltitudeM: 12 + (tick % 8),
              alignment01: 0.8 + (tick % 20) * 0.01,
            },
            race: {
              active: true,
              lap: 2,
              totalLaps: 3,
              gate: (tick % 12) + 1,
              totalGates: 12,
              elapsedMs: 30_000 + tick * 16,
              lastSplitMs: 9_800,
              ghostDeltaMs: (tick % 2 === 0 ? -1 : 1) * 120,
              bestLapMs: 41_200,
            },
          });
        }
      },
      { rounds: 5, warmups: 2, pauseMs: 10 },
    );
    console.log(
      `starship-hud (60 updates): ${budget.normalisedMs.toFixed(3)} ms after runner factor ${budget.runnerFactor.toFixed(2)} (real budget 1.5 ms)`,
    );
    expect(budget.normalisedMs).toBeLessThan(15.0);

    // Idempotent destroy cleans style & children completely.
    ui.destroy();
    ui.destroy();
    expect(el.hidden).toBe(true);
    expect(el.childElementCount).toBe(0);
    expect(document.querySelector('[data-aw-panel-style="starship-hud"]')).toBeNull();
  });
});

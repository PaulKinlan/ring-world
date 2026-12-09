import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { mountChordArcPanel } from './panel.ts';
import {
  CHORD_DRIVE_ACTION_EVENT,
  CHORD_DRIVE_EVENT,
  CHORD_DRIVE_READY_EVENT,
  type ChordDriveActionDetail,
  type ChordDriveHudDetail,
} from './types.ts';

function parseRgb(color: string): [number, number, number] {
  const m = color.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
  if (!m) return [0, 0, 0];
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function relLuminance([r, g, b]: [number, number, number]): number {
  const chan = [r, g, b].map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * (chan[0] ?? 0) + 0.7152 * (chan[1] ?? 0) + 0.0722 * (chan[2] ?? 0);
}

function contrastRatio(fg: string, bg: string): number {
  const l1 = relLuminance(parseRgb(fg));
  const l2 = relLuminance(parseRgb(bg));
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

describe('ui/panels/chord-arc Chromium (#331)', () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()?.();
  });

  it('stays dormant with zero DOM nodes until activated, replays via READY handshake, renders readiness/weightless/actions, meets WCAG AA >= 4.5:1, and hides under .aw-clean', () => {
    let readyCount = 0;
    const onReady = () => {
      readyCount++;
    };
    document.addEventListener(CHORD_DRIVE_READY_EVENT, onReady);
    cleanups.push(() => document.removeEventListener(CHORD_DRIVE_READY_EVENT, onReady));

    const actions: ChordDriveActionDetail[] = [];
    const onAction = (ev: Event) => {
      actions.push((ev as CustomEvent<ChordDriveActionDetail>).detail);
    };
    document.addEventListener(CHORD_DRIVE_ACTION_EVENT, onAction);
    cleanups.push(() => document.removeEventListener(CHORD_DRIVE_ACTION_EVENT, onAction));

    const wrap = document.createElement('div');
    wrap.className = 'aw-ui';
    const host = document.createElement('section');
    wrap.append(host);
    document.body.append(wrap);
    cleanups.push(() => wrap.remove());

    const handle = mountChordArcPanel(host);
    cleanups.push(() => handle.destroy());

    // Dormant before flag activates: hidden, zero child nodes, READY dispatched once.
    expect(readyCount).toBe(1);
    expect(host.hidden).toBe(true);
    expect(host.childElementCount).toBe(0);

    // 1. Below air slab -> shows climb guidance.
    document.dispatchEvent(
      new CustomEvent<ChordDriveHudDetail>(CHORD_DRIVE_EVENT, {
        detail: {
          active: true,
          phase: 'locked',
          aboveAirSlab: false,
          altitudeM: 12_000,
          airSlabTopM: 30_000,
          effectiveG: 1.0,
        },
      }),
    );
    expect(host.hidden).toBe(false);
    expect(host.querySelector('.aw-ca-readiness')?.textContent).toBe(
      'Climb above air slab: 18.0 km',
    );

    // 2. Armed & coasting weightless 0.00 g -> renders SVG arc, metrics, 0.00 g badge, Abort action.
    document.dispatchEvent(
      new CustomEvent<ChordDriveHudDetail>(CHORD_DRIVE_EVENT, {
        detail: {
          active: true,
          phase: 'coast',
          aboveAirSlab: true,
          altitudeM: 420_000,
          airSlabTopM: 30_000,
          targetSector: 'tavu-mirel',
          bearingDeg: 270,
          distanceM: 640_000,
          apexAltM: 520_000,
          etaS: 72,
          effectiveG: 0.0,
          progress: 0.45,
          previewPoints: [
            { x: 0, y: 0 },
            { x: 0.5, y: 1 },
            { x: 1, y: 0 },
          ],
        },
      }),
    );
    const gBadge = host.querySelector<HTMLElement>('.aw-ca-gbadge');
    expect(gBadge?.dataset.weightless).toBe('true');
    expect(gBadge?.textContent).toBe('0.00 g · Weightless');
    expect(host.querySelector('.aw-ca-arc path')?.getAttribute('d')).toContain('M4.0,28.0');

    // WCAG 2.2 AA contrast (>= 4.5:1) across phase, readiness, weightless badge, and button.
    const panelBg = getComputedStyle(host).backgroundColor;
    const phaseEl = host.querySelector<HTMLElement>('.aw-ca-phase');
    const readinessEl = host.querySelector<HTMLElement>('.aw-ca-readiness');
    const btnEl = host.querySelector<HTMLButtonElement>('button.aw-ca-btn');
    expect(
      phaseEl && contrastRatio(getComputedStyle(phaseEl).color, panelBg),
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      readinessEl && contrastRatio(getComputedStyle(readinessEl).color, panelBg),
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      gBadge &&
        contrastRatio(getComputedStyle(gBadge).color, getComputedStyle(gBadge).backgroundColor),
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      btnEl &&
        contrastRatio(getComputedStyle(btnEl).color, getComputedStyle(btnEl).backgroundColor),
    ).toBeGreaterThanOrEqual(4.5);

    // Clicking Abort dispatches structured CHORD_DRIVE_ACTION_EVENT.
    btnEl?.click();
    expect(actions).toEqual([{ action: 'abort' }]);

    // .aw-clean auto-hides the panel via CSS.
    wrap.classList.add('aw-clean');
    expect(getComputedStyle(host).display).toBe('none');
    wrap.classList.remove('aw-clean');
    expect(getComputedStyle(host).display).not.toBe('none');

    // Deactivating hides the panel cleanly.
    document.dispatchEvent(
      new CustomEvent<ChordDriveHudDetail>(CHORD_DRIVE_EVENT, {
        detail: {
          active: false,
          phase: 'locked',
          aboveAirSlab: false,
          altitudeM: 0,
          airSlabTopM: 30_000,
        },
      }),
    );
    expect(host.hidden).toBe(true);
  });

  it('meets < 0.01 ms dormant and < 0.15 ms active update budgets via measureBudget', async () => {
    const host = document.createElement('section');
    document.body.append(host);
    cleanups.push(() => host.remove());
    const handle = mountChordArcPanel(host);
    cleanups.push(() => handle.destroy());

    const N = 300;
    const dormant = await measureBudget(() => {
      for (let i = 0; i < N; i++) {
        handle.render?.(new Set());
      }
    });
    const dormantPerCallMs = dormant.normalisedMs / N;

    const pts = Array.from({ length: 32 }, (_, i) => ({
      x: i / 31,
      y: Math.sin((i / 31) * Math.PI),
    }));
    const active = await measureBudget(() => {
      for (let i = 0; i < N; i++) {
        handle.applySnapshot({
          active: true,
          phase: 'coast',
          aboveAirSlab: true,
          altitudeM: 120_000 + i * 100,
          airSlabTopM: 30_000,
          targetSector: 'basne-gen',
          bearingDeg: 270,
          distanceM: 480_000,
          apexAltM: 500_000,
          etaS: Math.max(1, 90 - (i % 90)),
          effectiveG: 0.0,
          progress: (i % 100) / 100,
          previewPoints: pts,
        });
      }
    });
    const activePerCallMs = active.normalisedMs / N;

    console.log(
      `[chord-arc/ui] dormant=${dormantPerCallMs.toFixed(5)} ms (budget 0.010 ms), active=${activePerCallMs.toFixed(5)} ms (budget 0.150 ms, factor=${active.runnerFactor.toFixed(2)})`,
    );
    // Real budgets: dormant < 0.01 ms, active < 0.15 ms (10x CI guard per AGENTS.md rule 9).
    expect(dormantPerCallMs).toBeLessThan(0.1);
    expect(activePerCallMs).toBeLessThan(1.5);
  });

  it('validates direct applySnapshot input and tears down idempotently (batch 3 guards)', () => {
    const actions: ChordDriveActionDetail[] = [];
    const onAction = (ev: Event) => {
      actions.push((ev as CustomEvent<ChordDriveActionDetail>).detail);
    };
    document.addEventListener(CHORD_DRIVE_ACTION_EVENT, onAction);
    cleanups.push(() => document.removeEventListener(CHORD_DRIVE_ACTION_EVENT, onAction));

    const host = document.createElement('section');
    document.body.appendChild(host);
    cleanups.push(() => host.remove());
    const handle = mountChordArcPanel(host);

    expect(() => handle.applySnapshot(null as never)).not.toThrow();
    expect(() => handle.applySnapshot([{ active: true }] as never)).not.toThrow();
    expect(() =>
      document.dispatchEvent(new CustomEvent(CHORD_DRIVE_EVENT, { detail: [{ active: true }] })),
    ).not.toThrow();
    expect(host.hidden).toBe(true);
    expect(host.childElementCount).toBe(0);

    // Unnormalized direct input is sanitized: NaN never reaches the DOM or the SVG path.
    handle.applySnapshot({
      active: true,
      phase: 'coast',
      aboveAirSlab: true,
      altitudeM: Number.NaN,
      airSlabTopM: 30_000,
      effectiveG: Number.NaN,
      etaS: Number.POSITIVE_INFINITY,
      progress: Number.NaN,
      previewPoints: [
        { x: 0, y: 0 },
        { x: Number.NaN, y: 1 },
        { x: 1, y: 0 },
      ],
    } as ChordDriveHudDetail);
    expect(host.hidden).toBe(false);
    expect(host.textContent).not.toContain('NaN');
    expect(host.querySelector('path')?.getAttribute('d') ?? '').not.toContain('NaN');

    const btn = host.querySelector('button.aw-ca-btn') as HTMLButtonElement;
    handle.destroy();
    expect(() => handle.destroy()).not.toThrow();
    expect(host.hidden).toBe(true);
    expect(host.childElementCount).toBe(0);
    btn.click();
    expect(actions).toHaveLength(0);
    handle.applySnapshot({
      active: true,
      phase: 'standby',
      aboveAirSlab: true,
      altitudeM: 40_000,
      airSlabTopM: 30_000,
    });
    expect(host.childElementCount).toBe(0);
  });
});

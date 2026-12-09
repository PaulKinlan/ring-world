// Deterministic Node unit tests for `packages/ui/src/panels/starship-hud` (normalization,
// formatters, CSS hygiene, forced-colors, reduced-motion, and exact WCAG 2.2 AA contrast).
import { describe, expect, it } from 'vitest';
import {
  formatDockingDistance,
  formatDockingLockBadge,
  formatDockingVectors,
  formatGhostDeltaMs,
  formatRaceClockMs,
  normalizeStarshipHudDetail,
  STARSHIP_HUD_CSS,
} from './public.ts';

function relLuminance(r: number, g: number, b: number): number {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  // Exact WCAG 2.2 sRGB relative luminance weights (0.2126 R + 0.7152 G + 0.0722 B).
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}

function contrastOnComposite(
  fgHex: string,
  bgRgba: [number, number, number, number],
  backdrop: [number, number, number] = [255, 255, 255],
): number {
  const [fr, fg, fb] = hexToRgb(fgHex);
  const [br, bg, bb, ba] = bgRgba;
  const cr = br * ba + backdrop[0] * (1 - ba);
  const cg = bg * ba + backdrop[1] * (1 - ba);
  const cb = bb * ba + backdrop[2] * (1 - ba);
  const l1 = relLuminance(fr, fg, fb);
  const l2 = relLuminance(cr, cg, cb);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

describe('starship-hud types, formatters, CSS hygiene & WCAG AA', () => {
  it('sanitizes untrusted custom event payloads and clamps NaN/Infinity/-0 safely', () => {
    expect(normalizeStarshipHudDetail(null)).toBeNull();
    expect(normalizeStarshipHudDetail({})).toBeNull();
    expect(normalizeStarshipHudDetail({ active: '1' })).toBeNull();

    const clean = normalizeStarshipHudDetail({
      active: true,
      reducedMotion: true,
      docking: {
        phase: 'flare',
        padLabel: '   ',
        padDistanceM: Number.POSITIVE_INFINITY,
        lateralOffsetM: -999,
        verticalSlopeErrorM: Number.NaN,
        flareAltitudeM: -0,
        alignment01: 1.5,
      },
      race: {
        active: true,
        lap: 5,
        totalLaps: 3,
        gate: -2,
        totalGates: 12,
        elapsedMs: 65_432.1,
        lastSplitMs: Number.NaN,
        ghostDeltaMs: -420,
        bestLapMs: 61_200,
        trackLabel: '   NIVEN ARCHWAY  ',
      },
    });

    expect(clean).not.toBeNull();
    expect(clean?.active).toBe(true);
    expect(clean?.visible).toBe(true);
    expect(clean?.reducedMotion).toBe(true);
    expect(clean?.docking.active).toBe(true);
    expect(clean?.docking.phase).toBe('flare');
    expect(clean?.docking.padLabel).toBe('LANDING PAD');
    expect(clean?.docking.padDistanceM).toBe(0);
    expect(clean?.docking.lateralOffsetM).toBe(-500);
    expect(clean?.docking.verticalSlopeErrorM).toBe(0);
    expect(Object.is(clean?.docking.flareAltitudeM, -0)).toBe(false);
    expect(clean?.docking.alignment01).toBe(1);
    expect(clean?.race.active).toBe(true);
    expect(clean?.race.lap).toBe(3);
    expect(clean?.race.gate).toBe(0);
    expect(clean?.race.trackLabel).toBe('NIVEN ARCHWAY');
    expect(clean?.race.ghostDeltaMs).toBe(-420);
  });

  it('formats docking badges, alignment vectors, race split clock & ghost delta cleanly', () => {
    expect(formatDockingLockBadge('scanning', false)).toEqual({
      label: 'PAD SCANNING',
      tone: 'scan',
    });
    expect(formatDockingLockBadge('approach', false)).toEqual({
      label: 'GUIDANCE ACTIVE',
      tone: 'guide',
    });
    expect(formatDockingLockBadge('aligned', false)).toEqual({
      label: 'GLIDE LOCKED',
      tone: 'locked',
    });
    expect(formatDockingLockBadge('flare', false)).toEqual({
      label: 'FLARE CAPTURE',
      tone: 'locked',
    });
    expect(formatDockingLockBadge('wave-off', false)).toEqual({
      label: 'WAVE OFF',
      tone: 'warn',
    });
    expect(formatDockingLockBadge('approach', true)).toEqual({
      label: 'DOCKED LOCK',
      tone: 'locked',
    });

    expect(formatDockingDistance(245.4)).toBe('245 m');
    expect(formatDockingDistance(1_840)).toBe('1.84 km');
    expect(formatDockingVectors(0.94, 0.1, 6.2)).toEqual({
      alignLine: 'ALIGN 94% · CENTER',
      flareLine: 'FLARE 6.2 m',
      pct: 94,
    });
    expect(formatDockingVectors(0.62, -4.5, 18.0)).toEqual({
      alignLine: 'ALIGN 62% · -4.5m L',
      flareLine: 'FLARE 18.0 m',
      pct: 62,
    });

    expect(formatRaceClockMs(65_438)).toBe('01:05.43');
    expect(formatGhostDeltaMs(null)).toEqual({ label: 'GHOST --', tone: 'neutral' });
    expect(formatGhostDeltaMs(-420)).toEqual({ label: '-0.42s AHEAD', tone: 'ahead' });
    expect(formatGhostDeltaMs(315)).toEqual({ label: '+0.32s BEHIND', tone: 'behind' });
  });

  it('obeys CSS hygiene (#5106), forced-colors system keywords, focus-visible, and WCAG 2.2 AA', () => {
    expect(STARSHIP_HUD_CSS).not.toContain('!important');
    expect(STARSHIP_HUD_CSS).not.toContain('.aw-ui[hidden]');
    expect(STARSHIP_HUD_CSS).toContain('html.aw-clean .aw-panel.aw-p-starship-hud');
    expect(STARSHIP_HUD_CSS).toContain('.aw-ui.aw-clean .aw-panel.aw-p-starship-hud');
    expect(STARSHIP_HUD_CSS).toContain('@media (prefers-reduced-motion: reduce)');
    expect(STARSHIP_HUD_CSS).toContain('[data-reduced-motion="true"]');
    expect(STARSHIP_HUD_CSS).toContain(':focus-visible');

    const fcIdx = STARSHIP_HUD_CSS.indexOf('@media (forced-colors: active)');
    expect(fcIdx).toBeGreaterThan(-1);
    const fcBlock = STARSHIP_HUD_CSS.slice(fcIdx);
    expect(fcBlock).toContain('Canvas');
    expect(fcBlock).toContain('CanvasText');
    expect(fcBlock).toContain('ButtonFace');
    expect(fcBlock).toContain('ButtonText');
    expect(fcBlock).toContain('Highlight');
    expect(fcBlock).toContain('HighlightText');
    expect(fcBlock).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(fcBlock).not.toContain('rgb(');
    expect(fcBlock).not.toContain('rgba(');

    const panelBg: [number, number, number, number] = [10, 14, 22, 0.9];
    for (const fg of ['#f3f7ff', '#c6d4e8', '#7ce6ff', '#7ef2b4', '#ff9e9e']) {
      expect(contrastOnComposite(fg, panelBg), `${fg} over panel bg`).toBeGreaterThanOrEqual(4.5);
    }
    expect(contrastOnComposite('#f3f7ff', [20, 32, 51, 1])).toBeGreaterThanOrEqual(4.5);
    expect(contrastOnComposite('#081420', [124, 230, 255, 1])).toBeGreaterThanOrEqual(4.5);
    expect(contrastOnComposite('#081420', [126, 242, 180, 1])).toBeGreaterThanOrEqual(4.5);
    expect(contrastOnComposite('#081420', [255, 158, 158, 1])).toBeGreaterThanOrEqual(4.5);
    expect(contrastOnComposite('#081420', [255, 212, 121, 1])).toBeGreaterThanOrEqual(4.5);
  });
});

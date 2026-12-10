// Deterministic Node unit tests for `packages/ui/src/panels/flight-overdrive` (normalization,
// formatters, CSS hygiene, forced-colors, reduced-motion, and exact WCAG 2.2 AA contrast).
import { describe, expect, it } from 'vitest';
import {
  FLIGHT_OVERDRIVE_CSS,
  FLIGHT_OVERDRIVE_MAX_COMBO,
  formatCapacitorStatus,
  formatComboEventLabel,
  formatMachBadge,
  formatManeuverStatus,
  formatScoreNumber,
  formatSpeedLine,
  formatThermalStatus,
  normalizeFlightOverdriveDetail,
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

describe('flight-overdrive HUD types, formatters, CSS hygiene & WCAG AA', () => {
  it('normalizes untrusted event payloads and clamps NaN/Infinity/-0 cleanly', () => {
    expect(normalizeFlightOverdriveDetail(null)).toBeNull();
    expect(normalizeFlightOverdriveDetail({})).toBeNull();
    expect(normalizeFlightOverdriveDetail({ active: 'yes' })).toBeNull();

    const clean = normalizeFlightOverdriveDetail({
      active: true,
      tier: 'flycycle',
      speedMps: Number.NaN,
      machRatio: Number.POSITIVE_INFINITY,
      overdriveTier: 99 as 3,
      heat: 1.8,
      energy: -0.4,
      ventProgress: -0,
      gLoad: Number.NEGATIVE_INFINITY,
      comboMultiplier: 42,
      comboScore: 12_345.6,
      bestScore: 5_000,
      comboTimerFrac: 2.5,
      lastComboEvent: 'boost-gate',
      reducedMotion: true,
    });
    expect(clean).not.toBeNull();
    expect(clean?.active).toBe(true);
    expect(clean?.visible).toBe(true);
    expect(clean?.tier).toBe('flycycle');
    expect(clean?.speedMps).toBe(0);
    expect(clean?.machRatio).toBe(0);
    expect(clean?.overdriveTier).toBe(0);
    expect(clean?.heat).toBe(1);
    expect(clean?.energy).toBe(0);
    expect(Object.is(clean?.ventProgress, -0)).toBe(false);
    expect(clean?.gLoad).toBe(1);
    expect(clean?.comboMultiplier).toBe(FLIGHT_OVERDRIVE_MAX_COMBO);
    expect(clean?.comboScore).toBe(12_346);
    expect(clean?.bestScore).toBe(12_346);
    expect(clean?.comboTimerFrac).toBe(1);
    expect(clean?.lastComboEvent).toBe('boost-gate');
    expect(clean?.reducedMotion).toBe(true);
  });

  it('rejects array and prototype-inherited event payloads cleanly', () => {
    expect(normalizeFlightOverdriveDetail([])).toBeNull();
    const protoOnly = Object.create({ active: true, speedMps: 500, machRatio: 1.5 });
    expect(normalizeFlightOverdriveDetail(protoOnly)).toBeNull();

    const inheritedFields = Object.create({
      visible: false,
      tier: 'flycycle',
      speedMps: 900,
      machRatio: 2.5,
      overdriveTier: 3,
      heat: 0.9,
      energy: 0.1,
      overheated: true,
      boostEffective: true,
      activeManeuver: 'barrel-roll',
      gLoad: 8,
      evadeActive: true,
      canyonSkimming: true,
      comboMultiplier: 7,
      comboScore: 5_000,
      bestScore: 9_000,
      comboTimerFrac: 0.75,
      lastComboEvent: 'boost-gate',
      reducedMotion: true,
    }) as Record<string, unknown>;
    inheritedFields.active = true;
    const norm = normalizeFlightOverdriveDetail(inheritedFields);
    expect(norm).toEqual({
      active: true,
      visible: true,
      tier: 'ship',
      speedMps: 0,
      machRatio: 0,
      overdriveTier: 0,
      heat: 0,
      energy: 1,
      overheated: false,
      ventProgress: 0,
      boostEffective: false,
      shockPulse: 0,
      activeManeuver: 'none',
      gLoad: 1,
      evadeActive: false,
      canyonSkimming: false,
      comboMultiplier: 1,
      comboScore: 0,
      bestScore: 0,
      comboTimerFrac: 0,
      lastComboEvent: null,
      reducedMotion: false,
    });
  });

  it('formats Mach regimes, speeds, thermal vent states, capacitor, maneuvers & combo scores', () => {
    expect(formatMachBadge(0.42, 0)).toEqual({ text: 'M 0.42', regime: 'subsonic' });
    expect(formatMachBadge(0.94, 1)).toEqual({ text: 'M 0.94 · TRANSONIC', regime: 'transonic' });
    expect(formatMachBadge(1.48, 2)).toEqual({
      text: 'M 1.48 · SUPERSONIC',
      regime: 'supersonic',
    });
    expect(formatMachBadge(2.35, 3)).toEqual({ text: 'M 2.35 · OVERDRIVE', regime: 'overdrive' });

    expect(formatSpeedLine(520, 1.0, 'ship')).toBe('SHIP · 520 m/s · 1.0 G');
    expect(formatSpeedLine(999.6, 1.0, 'ship')).toBe('SHIP · 1.00 km/s · 1.0 G');
    expect(formatSpeedLine(1_340, 2.4, 'ship')).toBe('SHIP · 1.34 km/s · 2.4 G');
    expect(formatSpeedLine(112, 1.8, 'flycycle')).toBe('FLYCYCLE · 112 m/s · 1.8 G');

    expect(formatThermalStatus(0.25, false, 0)).toEqual({
      pct: 25,
      label: '25% COOL',
      severity: 'cool',
    });
    expect(formatThermalStatus(0.66, false, 0)).toEqual({
      pct: 66,
      label: '66% WARM',
      severity: 'warm',
    });
    expect(formatThermalStatus(0.92, false, 0)).toEqual({
      pct: 92,
      label: '92% CRITICAL',
      severity: 'hot',
    });
    expect(formatThermalStatus(0.75, true, 0.38)).toEqual({
      pct: 75,
      label: 'VENTING 38%',
      severity: 'overheat',
    });

    expect(formatCapacitorStatus(0.85, false)).toEqual({
      pct: 85,
      label: '85% READY',
      state: 'ready',
    });
    expect(formatCapacitorStatus(0.64, true)).toEqual({
      pct: 64,
      label: '64% BURN',
      state: 'burning',
    });
    expect(formatCapacitorStatus(0.12, false)).toEqual({
      pct: 12,
      label: '12% LOW',
      state: 'low',
    });

    expect(formatManeuverStatus('barrel-roll', true, false)).toBe('BARREL ROLL · EVADE');
    expect(formatManeuverStatus('barrel-roll', false, false)).toBe('BARREL ROLL');
    expect(formatManeuverStatus('split-s', false, false)).toBe('SPLIT-S · HIGH-G');
    expect(formatManeuverStatus('thermal-slingshot', false, false)).toBe('THERMAL SLINGSHOT');
    expect(formatManeuverStatus('none', false, true)).toBe('CANYON SKIM');
    expect(formatManeuverStatus('none', false, false)).toBe('STABLE');
    expect(formatManeuverStatus('unknown' as never, false, true)).toBe('CANYON SKIM');
    expect(formatManeuverStatus('unknown' as never, false, false)).toBe('STABLE');

    expect(formatComboEventLabel('boost-gate')).toBe('Boost Gate');
    expect(formatComboEventLabel('canyon-skim')).toBe('Canyon Skim');
    expect(formatComboEventLabel('thermal-slingshot')).toBe('Thermal Slingshot');
    expect(formatComboEventLabel('barrel-evade')).toBe('Barrel Evade');
    expect(formatComboEventLabel('split-s-turn')).toBe('Split-S Turn');
    expect(formatComboEventLabel(null)).toBe('');

    expect(formatScoreNumber(0)).toBe('0');
    expect(formatScoreNumber(12_450)).toBe('12,450');
    expect(formatScoreNumber(1_234_567)).toBe('1,234,567');
  });

  it('obeys CSS hygiene (#5106), forced-colors system tokens, reduced-motion, and WCAG 2.2 AA (>= 4.5:1 with 0.0722 blue)', () => {
    expect(FLIGHT_OVERDRIVE_CSS).not.toContain('!important');
    expect(FLIGHT_OVERDRIVE_CSS).not.toContain('.aw-ui[hidden]');
    expect(FLIGHT_OVERDRIVE_CSS).toContain('html.aw-clean .aw-panel.aw-p-flight-overdrive');
    expect(FLIGHT_OVERDRIVE_CSS).toContain('body.aw-clean .aw-panel.aw-p-flight-overdrive');
    expect(FLIGHT_OVERDRIVE_CSS).toContain(
      'body:has(.aw-ui.aw-clean) .aw-panel.aw-p-flight-overdrive',
    );
    expect(FLIGHT_OVERDRIVE_CSS).toContain('.aw-ui.aw-clean .aw-panel.aw-p-flight-overdrive');
    expect(FLIGHT_OVERDRIVE_CSS).toContain('.aw-clean .aw-panel.aw-p-flight-overdrive');
    expect(FLIGHT_OVERDRIVE_CSS).toContain('100dvw');
    expect(FLIGHT_OVERDRIVE_CSS).toContain('@media (prefers-reduced-motion: reduce)');
    expect(FLIGHT_OVERDRIVE_CSS).toContain('[data-reduced-motion="true"]');

    const fcIdx = FLIGHT_OVERDRIVE_CSS.indexOf('@media (forced-colors: active)');
    expect(fcIdx).toBeGreaterThan(-1);
    const fcBlock = FLIGHT_OVERDRIVE_CSS.slice(fcIdx);
    expect(fcBlock).toContain('forced-color-adjust: auto');
    expect(fcBlock).toContain('forced-color-adjust: none');
    expect(fcBlock).toContain('Canvas');
    expect(fcBlock).toContain('CanvasText');
    expect(fcBlock).toContain('Highlight');
    expect(fcBlock).toContain('HighlightText');
    expect(fcBlock).toContain('ButtonFace');
    expect(fcBlock).toContain('ButtonText');
    expect(fcBlock).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(fcBlock).not.toContain('rgb(');
    expect(fcBlock).not.toContain('rgba(');

    // Every foreground color on panel surface (rgb(10 14 22 / 0.90) over bright white sky) >= 4.5:1 AA.
    const panelBg: [number, number, number, number] = [10, 14, 22, 0.9];
    for (const fg of ['#f3f7ff', '#c6d4e8', '#7ce6ff', '#7ef2b4', '#ffd479', '#ff9e9e']) {
      expect(contrastOnComposite(fg, panelBg), `${fg} over panel bg`).toBeGreaterThanOrEqual(4.5);
    }
    // Pill badges: dark ink #081420 on #ffd479 (combo) and #7ce6ff (active maneuver), plus #f3f7ff on #142033.
    expect(contrastOnComposite('#081420', [255, 212, 121, 1])).toBeGreaterThanOrEqual(4.5);
    expect(contrastOnComposite('#081420', [124, 230, 255, 1])).toBeGreaterThanOrEqual(4.5);
    expect(contrastOnComposite('#f3f7ff', [20, 32, 51, 1])).toBeGreaterThanOrEqual(4.5);
  });
});

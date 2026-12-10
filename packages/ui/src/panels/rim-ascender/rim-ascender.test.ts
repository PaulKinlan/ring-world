import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { RIM_ASCENDER_CSS } from './panel.ts';
import {
  buildRimProfileGeometry,
  classifyAtmosphereZone,
  formatAltitudeGauge,
  formatAtmosphereZoneLabel,
  formatCompactAltitude,
  formatLoadTelemetryLine,
  formatRimAscenderPhaseLabel,
  formatThresholdLegend,
  formatVacuumSavingsBadge,
  normalizeRimAscenderDetail,
  RIM_ASCENDER_DEFAULT_CEILING_M,
  RIM_ASCENDER_DEFAULT_PRESSURIZATION_ALT_M,
  RIM_ASCENDER_DEFAULT_VACUUM_ENTRY_ALT_M,
  RIM_ASCENDER_EVENT,
  RIM_ASCENDER_READY_EVENT,
  RIM_ASCENDER_SVG_HEIGHT,
  RIM_ASCENDER_SVG_WIDTH,
} from './types.ts';

describe('rim-ascender barometric gauge formatting, sanitization & SVG profile geometry (#173)', () => {
  it('exports stable event names and barometric threshold constants', () => {
    expect(RIM_ASCENDER_EVENT).toBe('arcward:rim-ascender');
    expect(RIM_ASCENDER_READY_EVENT).toBe('arcward:rim-ascender-ready');
    expect(RIM_ASCENDER_DEFAULT_PRESSURIZATION_ALT_M).toBe(3_660);
    expect(RIM_ASCENDER_DEFAULT_VACUUM_ENTRY_ALT_M).toBe(39_140);
    expect(RIM_ASCENDER_DEFAULT_CEILING_M).toBe(60_000);
    expect(RIM_ASCENDER_SVG_WIDTH).toBe(188);
    expect(RIM_ASCENDER_SVG_HEIGHT).toBe(54);
  });

  it('classifies barometric zones and formats altitude, density, phase, loads & savings readouts', () => {
    expect(classifyAtmosphereZone(0.95, 420)).toBe('sea-level');
    expect(classifyAtmosphereZone(0.65, 3_660)).toBe('pressurized');
    expect(classifyAtmosphereZone(0.22, 12_800)).toBe('pressurized');
    expect(classifyAtmosphereZone(0.009, 39_500)).toBe('vacuum');
    expect(classifyAtmosphereZone(0.05, 40_000)).toBe('vacuum');

    expect(formatRimAscenderPhaseLabel('climb')).toBe('Climb');
    expect(formatRimAscenderPhaseLabel('vacuum-cruise')).toBe('Vacuum Cruise');
    expect(formatRimAscenderPhaseLabel('reentry')).toBe('Re-Entry');

    expect(formatAtmosphereZoneLabel('sea-level')).toBe('Open Air');
    expect(formatAtmosphereZoneLabel('pressurized')).toBe('Cabin Pressurized');
    expect(formatAtmosphereZoneLabel('vacuum')).toBe('Vacuum');

    expect(formatCompactAltitude(640)).toBe('640 m');
    expect(formatCompactAltitude(3_660)).toBe('3.66 km');
    expect(formatCompactAltitude(39_140)).toBe('39.14 km');
    expect(formatCompactAltitude(120_500)).toBe('120.5 km');
    expect(formatThresholdLegend()).toBe('Press 3.66 km · Vac 39.14 km');

    const climbDetail = normalizeRimAscenderDetail({
      active: true,
      phase: 'climb',
      altitudeM: 12_400,
      rimWallHeightM: 60_000,
      densityRatio: 0.23,
      climbSpeedMps: 180,
      comfortG: 1.42,
      coriolisGuidewayG: 0.18,
    });
    expect(climbDetail).not.toBeNull();
    if (climbDetail) {
      const g = formatAltitudeGauge(climbDetail);
      expect(g.altitudeText).toBe('12.40 km ↑');
      expect(g.densityText).toBe('ρ/ρ₀ 0.23 · Cabin Pressurized');
      expect(g.phaseLabel).toBe('Climb');
      expect(g.phaseGlyph).toBe('↑');
      expect(g.zone).toBe('pressurized');
      expect(g.pressurizationTickPercent).toBeCloseTo((3_660 / 60_000) * 100, 2);
      expect(g.vacuumTickPercent).toBeCloseTo((39_140 / 60_000) * 100, 2);
      expect(formatLoadTelemetryLine(climbDetail)).toBe('1.42 g load · 0.18 g Cor · +180 m/s');
      expect(formatVacuumSavingsBadge(climbDetail)).toBe('');
    }

    const cruiseDetail = normalizeRimAscenderDetail({
      active: true,
      phase: 'vacuum-cruise',
      altitudeM: 44_200,
      rimWallHeightM: 60_000,
      densityRatio: 0.004,
      skyTrackSpeedMps: 2_400,
      direction: 'anti-spin',
      comfortG: 0.85,
      coriolisGuidewayG: 0.12,
      vacuumSavingsPercent: 94.4,
    });
    expect(cruiseDetail).not.toBeNull();
    if (cruiseDetail) {
      const g = formatAltitudeGauge(cruiseDetail);
      expect(g.altitudeText).toBe('44.20 km ═');
      expect(g.densityText).toBe('ρ/ρ₀ <0.01 · Vacuum');
      expect(g.phaseGlyph).toBe('═');
      expect(g.zone).toBe('vacuum');
      expect(formatLoadTelemetryLine(cruiseDetail)).toBe(
        '0.85 g load · 0.12 g Cor · 2.40 km/s anti-spin',
      );
      expect(formatVacuumSavingsBadge(cruiseDetail)).toBe('-94% drag E');
    }

    const reentryDetail = normalizeRimAscenderDetail({
      active: true,
      phase: 'reentry',
      altitudeM: 8_500,
      rimWallHeightM: 60_000,
      densityRatio: 0.37,
      climbSpeedMps: -210,
      comfortG: 2.35,
      coriolisGuidewayG: 0.24,
      energySavingsRatio: 18.5,
    });
    expect(reentryDetail).not.toBeNull();
    if (reentryDetail) {
      const g = formatAltitudeGauge(reentryDetail);
      expect(g.altitudeText).toBe('8.50 km ↓');
      expect(g.phaseGlyph).toBe('↓');
      expect(formatLoadTelemetryLine(reentryDetail)).toBe('2.35 g load · 0.24 g Cor · -210 m/s');
      expect(formatVacuumSavingsBadge(reentryDetail)).toBe('-95% drag E');
    }
  });

  it('sanitizes untrusted event payloads, folds -0/NaN/Infinity, and ignores inherited prototype fields', () => {
    expect(normalizeRimAscenderDetail(null)).toBeNull();
    expect(normalizeRimAscenderDetail('bad')).toBeNull();
    expect(normalizeRimAscenderDetail([])).toBeNull();

    const proto = {
      active: true,
      phase: 'vacuum-cruise',
      inVacuum: true,
      vacuumSavingsPercent: 99,
      rimSide: 'north',
      direction: 'spinward',
    };
    const polluted = Object.create(proto) as Record<string, unknown>;
    polluted.active = true;
    polluted.altitudeM = -0;
    polluted.densityRatio = Number.NaN;
    polluted.climbSpeedMps = Number.NEGATIVE_INFINITY;
    polluted.skyTrackSpeedMps = Number.POSITIVE_INFINITY;
    polluted.comfortG = -4;
    polluted.coriolisGuidewayG = -0;
    polluted.tripProgress = 4.2;
    polluted.phase = 'bogus';
    polluted.rimSide = 'east';
    polluted.direction = 'sideways';

    const normalized = normalizeRimAscenderDetail(polluted);
    expect(normalized).not.toBeNull();
    expect(normalized?.active).toBe(true);
    expect(normalized?.visible).toBe(true);
    expect(Object.is(normalized?.altitudeM, 0)).toBe(true);
    expect(normalized?.densityRatio).toBe(1);
    expect(normalized?.inVacuum).toBe(false);
    expect(normalized?.requiresPressurization).toBe(false);
    expect(normalized?.phase).toBe('climb');
    expect(Object.is(normalized?.climbSpeedMps, 0)).toBe(true);
    expect(Object.is(normalized?.skyTrackSpeedMps, 0)).toBe(true);
    expect(Object.is(normalized?.comfortG, 0)).toBe(true);
    expect(Object.is(normalized?.coriolisGuidewayG, 0)).toBe(true);
    expect(normalized?.vacuumSavingsPercent).toBeUndefined();
    expect(normalized?.rimSide).toBeUndefined();
    expect(normalized?.direction).toBeUndefined();
    expect(normalized?.tripProgress).toBe(1);
  });

  it('builds consistent SVG climb, vacuum sky-track arc, re-entry paths & threshold lines with zero NaN', () => {
    const climb = normalizeRimAscenderDetail({
      active: true,
      phase: 'climb',
      altitudeM: 18_000,
      rimWallHeightM: 60_000,
      densityRatio: 0.12,
      tripProgress: 0.16,
    });
    const cruise = normalizeRimAscenderDetail({
      active: true,
      phase: 'vacuum-cruise',
      altitudeM: 46_000,
      rimWallHeightM: 60_000,
      densityRatio: 0.003,
      tripProgress: 0.5,
    });
    const reentry = normalizeRimAscenderDetail({
      active: true,
      phase: 'reentry',
      altitudeM: 14_000,
      rimWallHeightM: 60_000,
      densityRatio: 0.19,
      tripProgress: 0.85,
    });
    expect(climb && cruise && reentry).toBeTruthy();
    if (!climb || !cruise || !reentry) return;

    const gClimb = buildRimProfileGeometry(climb);
    const gCruise = buildRimProfileGeometry(cruise);
    const gReentry = buildRimProfileGeometry(reentry);

    expect(gClimb.climbPath.startsWith('M ')).toBe(true);
    expect(gClimb.cruisePath.includes(' Q ')).toBe(true);
    expect(gClimb.reentryPath.startsWith('M ')).toBe(true);
    // Vacuum line sits visually higher (smaller SVG Y) than pressurization line, which sits above baseline.
    expect(gClimb.vacuumY).toBeLessThan(gClimb.pressurizationY);
    expect(gClimb.pressurizationY).toBeLessThan(gClimb.baselineY);
    // Pod marker moves monotonically left -> center -> right across climb -> cruise -> re-entry.
    expect(gClimb.markerX).toBeLessThan(gCruise.markerX);
    expect(gCruise.markerX).toBeLessThan(gReentry.markerX);
    // Cruise apex sits visually highest (smallest Y).
    expect(gCruise.markerY).toBeLessThan(gClimb.markerY);
    expect(gCruise.markerY).toBeLessThan(gReentry.markerY);

    for (const g of [gClimb, gCruise, gReentry]) {
      expect(g.climbPath.includes('NaN')).toBe(false);
      expect(g.cruisePath.includes('NaN')).toBe(false);
      expect(g.reentryPath.includes('NaN')).toBe(false);
      expect(Number.isFinite(g.markerX)).toBe(true);
      expect(Number.isFinite(g.markerY)).toBe(true);
    }
  });

  it('enforces #5106 CSS hygiene (0 !important, 0 .aw-ui[hidden], all 5 Clean View selectors, reduced-motion, forced-colors)', () => {
    expect(RIM_ASCENDER_CSS.includes('!important')).toBe(false);
    expect(RIM_ASCENDER_CSS.includes('.aw-ui[hidden]')).toBe(false);
    expect(RIM_ASCENDER_CSS).toContain('html.aw-clean .aw-panel.aw-p-rim-ascender');
    expect(RIM_ASCENDER_CSS).toContain('body.aw-clean .aw-panel.aw-p-rim-ascender');
    expect(RIM_ASCENDER_CSS).toContain('body:has(.aw-ui.aw-clean) .aw-panel.aw-p-rim-ascender');
    expect(RIM_ASCENDER_CSS).toContain('.aw-ui.aw-clean .aw-panel.aw-p-rim-ascender');
    expect(RIM_ASCENDER_CSS).toContain('.aw-clean .aw-panel.aw-p-rim-ascender');
    expect(RIM_ASCENDER_CSS).toContain('@media (prefers-reduced-motion: reduce)');
    expect(RIM_ASCENDER_CSS).toContain('@media (forced-colors: active)');
  });

  it('stays well inside its Rule-9 0.05 ms/call CPU budget for snapshot normalization & SVG profile layout', async () => {
    const sample = {
      active: true,
      phase: 'vacuum-cruise' as const,
      altitudeM: 44_200,
      rimWallHeightM: 60_000,
      densityRatio: 0.004,
      skyTrackSpeedMps: 2_400,
      direction: 'anti-spin' as const,
      comfortG: 0.92,
      coriolisGuidewayG: 0.14,
      vacuumSavingsPercent: 94.2,
      tripProgress: 0.52,
    };

    const N = 400;
    const m = await measureBudget(() => {
      for (let i = 0; i < N; i++) {
        const d = normalizeRimAscenderDetail(sample);
        if (!d) continue;
        formatAltitudeGauge(d);
        formatThresholdLegend(d.cabinPressurizationAltitudeM, d.vacuumEntryAltitudeM);
        formatLoadTelemetryLine(d);
        formatVacuumSavingsBadge(d);
        buildRimProfileGeometry(d);
      }
    });

    const perCallRawMs = m.ms / N;
    const perCallNormMs = m.normalisedMs / N;
    console.info(
      `[rim-ascender-ui node] update raw=${perCallRawMs.toFixed(4)}ms norm=${perCallNormMs.toFixed(4)}ms (runner ${m.runnerFactor.toFixed(2)}x, real budget <= 0.05ms, 10x cap 0.50ms)`,
    );
    // Real per-update CPU budget is <= 0.05 ms; Rule-9 10x shared-CI cap = 0.50 ms.
    expect(perCallNormMs).toBeLessThan(0.5);
  });
});

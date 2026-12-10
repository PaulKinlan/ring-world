import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { HYDRO_SKIMMER_CSS } from './panel.ts';
import {
  buildSkimmerProfileGeometry,
  classifySkimmerRegime,
  formatCascadeHandoffBadge,
  formatRiverCurrentLine,
  formatSkimmerGauge,
  formatSkimmerRegimeLabel,
  HYDRO_SKIMMER_DEFAULT_CAVITATION_MPS,
  HYDRO_SKIMMER_DEFAULT_MAX_RIDE_HEIGHT_M,
  HYDRO_SKIMMER_DEFAULT_MAX_SPEED_MPS,
  HYDRO_SKIMMER_DEFAULT_TAKEOFF_MPS,
  HYDRO_SKIMMER_EVENT,
  HYDRO_SKIMMER_READY_EVENT,
  HYDRO_SKIMMER_SVG_HEIGHT,
  HYDRO_SKIMMER_SVG_WIDTH,
  normalizeHydroSkimmerDetail,
} from './types.ts';

describe('hydro-skimmer lift gauge, cascade launch badge & SVG ride-height profile (#173)', () => {
  it('exports stable event names and hydrodynamic gauge constants', () => {
    expect(HYDRO_SKIMMER_EVENT).toBe('arcward:hydro-skimmer');
    expect(HYDRO_SKIMMER_READY_EVENT).toBe('arcward:hydro-skimmer-ready');
    expect(HYDRO_SKIMMER_DEFAULT_TAKEOFF_MPS).toBe(8.6);
    expect(HYDRO_SKIMMER_DEFAULT_CAVITATION_MPS).toBe(38);
    expect(HYDRO_SKIMMER_DEFAULT_MAX_SPEED_MPS).toBe(45);
    expect(HYDRO_SKIMMER_DEFAULT_MAX_RIDE_HEIGHT_M).toBe(1.2);
    expect(HYDRO_SKIMMER_SVG_WIDTH).toBe(188);
    expect(HYDRO_SKIMMER_SVG_HEIGHT).toBe(52);
  });

  it('classifies regimes, formats speed/drag/current/handoff readouts, and suppresses launch during cavitation', () => {
    expect(classifySkimmerRegime(0.05, 3.0, 8.6, false)).toBe('displacement');
    expect(classifySkimmerRegime(0.45, 6.5, 8.6, false)).toBe('planing');
    expect(classifySkimmerRegime(0.95, 22.0, 8.6, false)).toBe('foil-borne');
    expect(classifySkimmerRegime(1.0, 41.0, 8.6, true)).toBe('cavitating');

    expect(formatSkimmerRegimeLabel('displacement')).toBe('Displacement');
    expect(formatSkimmerRegimeLabel('planing')).toBe('Planing');
    expect(formatSkimmerRegimeLabel('foil-borne')).toBe('Foil-Borne');
    expect(formatSkimmerRegimeLabel('cavitating')).toBe('Cavitating');

    const foilDetail = normalizeHydroSkimmerDetail({
      active: true,
      groundSpeedMps: 24.5,
      waterRelativeSpeedMps: 20.3,
      currentSpeedMps: 4.2,
      foilTakeoffSpeedMps: 7.4,
      cavitationSpeedMps: 38.0,
      foilFraction: 0.96,
      foilDragDropRatio: 0.18,
      gRatio: 0.82,
      coriolisBankG: 0.14,
      cascadeUpdraftMps: 6.5,
      gliderHandoffReady: true,
      direction: 'anti-spin',
    });
    expect(foilDetail).not.toBeNull();
    if (foilDetail) {
      const g = formatSkimmerGauge(foilDetail);
      expect(g.speedText).toBe('24.5 m/s ⇪');
      expect(g.regime).toBe('foil-borne');
      expect(g.regimeLabel).toBe('Foil-Borne');
      expect(g.regimeGlyph).toBe('⇪');
      expect(g.dragText).toBe('Takeoff 7.4 m/s · -82% drag');
      expect(formatRiverCurrentLine(foilDetail)).toBe(
        'River +4.2 m/s · 0.14 g Cor · 0.82× g anti-spin',
      );
      expect(formatCascadeHandoffBadge(foilDetail)).toBe('↑ Cascade Launch +6.5 m/s');
    }

    // Cavitation must strictly suppress gliderHandoffReady even when requested true by an untrusted payload.
    const cavDetail = normalizeHydroSkimmerDetail({
      active: true,
      groundSpeedMps: 42.0,
      waterRelativeSpeedMps: 40.5,
      currentSpeedMps: 1.5,
      foilTakeoffSpeedMps: 8.6,
      cavitationSpeedMps: 38.0,
      cavitating: true,
      cascadeUpdraftMps: 8.0,
      gliderHandoffReady: true,
    });
    expect(cavDetail).not.toBeNull();
    if (cavDetail) {
      expect(cavDetail.regime).toBe('cavitating');
      expect(cavDetail.cavitating).toBe(true);
      expect(cavDetail.gliderHandoffReady).toBe(false);
      expect(formatSkimmerGauge(cavDetail).speedText).toBe('42.0 m/s ⚠');
      expect(formatCascadeHandoffBadge(cavDetail)).toBe('⚠ Cavitation');
    }
  });

  it('sanitizes untrusted event payloads, folds -0/NaN/Infinity, and ignores inherited prototype fields', () => {
    expect(normalizeHydroSkimmerDetail(null)).toBeNull();
    expect(normalizeHydroSkimmerDetail('bad')).toBeNull();
    expect(normalizeHydroSkimmerDetail([])).toBeNull();

    const proto = {
      active: true,
      regime: 'foil-borne',
      cavitating: true,
      gliderHandoffReady: true,
      direction: 'anti-spin',
    };
    const polluted = Object.create(proto) as Record<string, unknown>;
    polluted.active = true;
    polluted.groundSpeedMps = -0;
    polluted.waterRelativeSpeedMps = Number.NaN;
    polluted.currentSpeedMps = Number.NEGATIVE_INFINITY;
    polluted.foilTakeoffSpeedMps = Number.POSITIVE_INFINITY;
    polluted.foilFraction = -0;
    polluted.gRatio = Number.NaN;
    polluted.coriolisLateralAccelMps2 = 9.80665;
    polluted.cascadeUpdraftMps = -5;
    polluted.regime = 'bogus';
    polluted.direction = 'sideways';

    const normalized = normalizeHydroSkimmerDetail(polluted);
    expect(normalized).not.toBeNull();
    expect(normalized?.active).toBe(true);
    expect(normalized?.visible).toBe(true);
    expect(Object.is(normalized?.groundSpeedMps, 0)).toBe(true);
    expect(Object.is(normalized?.waterRelativeSpeedMps, 0)).toBe(true);
    expect(Object.is(normalized?.currentSpeedMps, 0)).toBe(true);
    expect(normalized?.foilTakeoffSpeedMps).toBe(HYDRO_SKIMMER_DEFAULT_TAKEOFF_MPS);
    expect(Object.is(normalized?.foilFraction, 0)).toBe(true);
    expect(normalized?.gRatio).toBe(1);
    expect(normalized?.coriolisBankG).toBeCloseTo(1, 5);
    expect(normalized?.cavitating).toBe(false);
    expect(normalized?.gliderHandoffReady).toBe(false);
    expect(normalized?.regime).toBe('displacement');
    expect(normalized?.direction).toBe('neutral');
  });

  it('builds SVG foil ride-height & wave-clearance profiles cleanly with zero NaN', () => {
    const disp = normalizeHydroSkimmerDetail({
      active: true,
      groundSpeedMps: 3.5,
      foilFraction: 0,
      rideHeightM: 0,
      waveHeightM: 0.24,
    });
    const foil = normalizeHydroSkimmerDetail({
      active: true,
      groundSpeedMps: 25.0,
      foilFraction: 1,
      rideHeightM: 0.96,
      waveHeightM: 0.24,
    });
    expect(disp && foil).toBeTruthy();
    if (!disp || !foil) return;

    const gDisp = buildSkimmerProfileGeometry(disp);
    const gFoil = buildSkimmerProfileGeometry(foil);

    expect(gDisp.wavePath.startsWith('M ')).toBe(true);
    expect(gDisp.hullPath.endsWith('Z')).toBe(true);
    expect(gDisp.strutPath.includes(' M ')).toBe(true);
    // Foil-borne hull lifts higher (smaller SVG Y) and clears wave crests cleanly.
    expect(gFoil.rideHeightY).toBeLessThan(gDisp.rideHeightY);
    expect(gFoil.clearanceM).toBeGreaterThan(0.8);
    expect(gDisp.clearanceM).toBe(0);

    for (const g of [gDisp, gFoil]) {
      expect(g.wavePath.includes('NaN')).toBe(false);
      expect(g.hullPath.includes('NaN')).toBe(false);
      expect(g.strutPath.includes('NaN')).toBe(false);
      expect(Number.isFinite(g.rideHeightY)).toBe(true);
    }
  });

  it('enforces #5106 CSS hygiene (0 !important, 0 .aw-ui[hidden], all 5 Clean View selectors, reduced-motion, forced-colors)', () => {
    expect(HYDRO_SKIMMER_CSS.includes('!important')).toBe(false);
    expect(HYDRO_SKIMMER_CSS.includes('.aw-ui[hidden]')).toBe(false);
    expect(HYDRO_SKIMMER_CSS).toContain('html.aw-clean .aw-panel.aw-p-hydro-skimmer');
    expect(HYDRO_SKIMMER_CSS).toContain('body.aw-clean .aw-panel.aw-p-hydro-skimmer');
    expect(HYDRO_SKIMMER_CSS).toContain('body:has(.aw-ui.aw-clean) .aw-panel.aw-p-hydro-skimmer');
    expect(HYDRO_SKIMMER_CSS).toContain('.aw-ui.aw-clean .aw-panel.aw-p-hydro-skimmer');
    expect(HYDRO_SKIMMER_CSS).toContain('.aw-clean .aw-panel.aw-p-hydro-skimmer');
    expect(HYDRO_SKIMMER_CSS).toContain('@media (prefers-reduced-motion: reduce)');
    expect(HYDRO_SKIMMER_CSS).toContain('@media (forced-colors: active)');
  });

  it('stays well inside its Rule-9 0.05 ms/call CPU budget for snapshot normalization & SVG foil profile layout', async () => {
    const sample = {
      active: true,
      groundSpeedMps: 24.5,
      waterRelativeSpeedMps: 20.3,
      currentSpeedMps: 4.2,
      foilTakeoffSpeedMps: 7.4,
      cavitationSpeedMps: 38.0,
      foilFraction: 0.96,
      foilDragDropRatio: 0.18,
      rideHeightM: 0.92,
      waveHeightM: 0.24,
      gRatio: 0.82,
      coriolisBankG: 0.14,
      cascadeUpdraftMps: 6.5,
      gliderHandoffReady: true,
      direction: 'anti-spin' as const,
    };

    const N = 400;
    const m = await measureBudget(() => {
      for (let i = 0; i < N; i++) {
        const d = normalizeHydroSkimmerDetail(sample);
        if (!d) continue;
        formatSkimmerGauge(d);
        formatRiverCurrentLine(d);
        formatCascadeHandoffBadge(d);
        buildSkimmerProfileGeometry(d);
      }
    });

    const perCallRawMs = m.ms / N;
    const perCallNormMs = m.normalisedMs / N;
    console.info(
      `[hydro-skimmer-ui node] update raw=${perCallRawMs.toFixed(4)}ms norm=${perCallNormMs.toFixed(4)}ms (runner ${m.runnerFactor.toFixed(2)}x, real budget <= 0.05ms, 10x cap 0.50ms)`,
    );
    // Real per-update CPU budget is <= 0.05 ms; Rule-9 10x shared-CI cap = 0.50 ms.
    expect(perCallNormMs).toBeLessThan(0.5);
  });
});

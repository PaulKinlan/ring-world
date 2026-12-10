import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { CORIOLIS_HOPS_CSS } from './panel.ts';
import {
  buildHopArcGeometry,
  CORIOLIS_GAUGE_MAX_G_RATIO,
  CORIOLIS_HOPS_EVENT,
  CORIOLIS_HOPS_READY_EVENT,
  CORIOLIS_SVG_HEIGHT,
  CORIOLIS_SVG_WIDTH,
  classifyGravityRegime,
  computeHopMarkerPoint,
  formatGravityReadout,
  formatGravityRegimeLabel,
  formatHopComparisonLine,
  formatTangentialSpeedLine,
  normalizeCoriolisHopsDetail,
} from './types.ts';

describe('coriolis-hops gauge formatting, sanitization & SVG arc geometry (#173)', () => {
  it('exports stable event names and gauge geometry constants', () => {
    expect(CORIOLIS_HOPS_EVENT).toBe('arcward:coriolis-hops');
    expect(CORIOLIS_HOPS_READY_EVENT).toBe('arcward:coriolis-hops-ready');
    expect(CORIOLIS_GAUGE_MAX_G_RATIO).toBe(3);
    expect(CORIOLIS_SVG_WIDTH).toBe(184);
    expect(CORIOLIS_SVG_HEIGHT).toBe(48);
  });

  it('classifies regimes and formats gravity readouts with non-colour directional glyphs', () => {
    expect(classifyGravityRegime(0)).toBe('float');
    expect(classifyGravityRegime(0.14)).toBe('float');
    expect(classifyGravityRegime(0.5)).toBe('low-g');
    expect(classifyGravityRegime(1.0)).toBe('nominal');
    expect(classifyGravityRegime(1.5)).toBe('high-grip');

    expect(formatGravityRegimeLabel('float')).toBe('Anti-Spin Float');
    expect(formatGravityRegimeLabel('low-g')).toBe('Anti-Spin Low-G');
    expect(formatGravityRegimeLabel('nominal')).toBe('Nominal 1g');
    expect(formatGravityRegimeLabel('high-grip')).toBe('Spinward High-Grip');

    const floatReadout = formatGravityReadout(0.05, 1);
    expect(floatReadout.text).toBe('0.05 g ↓');
    expect(floatReadout.ratioText).toBe('0.05×');
    expect(floatReadout.regime).toBe('float');
    expect(floatReadout.arrow).toBe('↓');
    expect(floatReadout.gaugeFraction).toBeCloseTo(0.05 / 3, 4);

    const nominal = formatGravityReadout(1.0, 1);
    expect(nominal.text).toBe('1.00 g ·');
    expect(nominal.regime).toBe('nominal');
    expect(nominal.gaugeFraction).toBeCloseTo(1 / 3, 4);

    const grip = formatGravityReadout(1.85, 1);
    expect(grip.text).toBe('1.85 g ↑');
    expect(grip.regime).toBe('high-grip');
    expect(grip.arrow).toBe('↑');
    expect(grip.gaugeFraction).toBeCloseTo(1.85 / 3, 4);

    expect(formatGravityReadout(Number.NaN, 1).text).toBe('1.00 g ·');
    expect(formatGravityReadout(9.5, 1).gaugeFraction).toBe(1);
    expect(formatGravityReadout(-0, 1).text).toBe('0.00 g ↓');
  });

  it('sanitizes untrusted event payloads, folds -0/NaN/Infinity, and ignores inherited prototype fields', () => {
    expect(normalizeCoriolisHopsDetail(null)).toBeNull();
    expect(normalizeCoriolisHopsDetail('bad')).toBeNull();
    expect(normalizeCoriolisHopsDetail([])).toBeNull();

    const proto = {
      active: true,
      effectiveG: 2.5,
      airborne: true,
      antiSpinHop: { apexM: 99, rangeM: 200 },
    };
    const polluted = Object.create(proto) as Record<string, unknown>;
    polluted.active = true;
    polluted.effectiveG = -0;
    polluted.nominalG = Number.NaN;
    polluted.tangentialSpeedMps = Number.NEGATIVE_INFINITY;
    polluted.spinSpeedMps = Number.POSITIVE_INFINITY;
    polluted.hopProgress = 2.5;
    polluted.hopDirection = 'bogus';
    polluted.spinwardHop = { apexM: 18.4, rangeM: 52.1, flightTimeS: Number.NaN };

    const normalized = normalizeCoriolisHopsDetail(polluted);
    expect(normalized).not.toBeNull();
    expect(normalized?.active).toBe(true);
    expect(normalized?.visible).toBe(true);
    expect(Object.is(normalized?.effectiveG, 0)).toBe(true);
    expect(normalized?.nominalG).toBe(1);
    expect(normalized?.gRatio).toBe(0);
    expect(Object.is(normalized?.tangentialSpeedMps, 0)).toBe(true);
    expect(normalized?.spinSpeedMps).toBe(0);
    expect(normalized?.airborne).toBe(false);
    expect(normalized?.hopProgress).toBe(1);
    expect(normalized?.hopDirection).toBe('neutral');
    expect(normalized?.antiSpinHop).toBeUndefined();
    expect(normalized?.spinwardHop).toEqual({ apexM: 18.4, rangeM: 52.1 });
  });

  it('formats tangential speed relative to v_spin and ballistic hop comparison lines', () => {
    expect(formatTangentialSpeedLine(0, 1200)).toBe('0 m/s · v_spin 1.20 km/s');
    expect(formatTangentialSpeedLine(-420, 1200)).toBe('-420 m/s anti-spin · 35% v_spin');
    expect(formatTangentialSpeedLine(180, 1200)).toBe('+180 m/s spinward · 15% v_spin');
    expect(formatTangentialSpeedLine(-0.2, 0)).toBe('0 m/s tangential');
    expect(formatTangentialSpeedLine(Number.NaN, Number.NaN)).toBe('0 m/s tangential');

    expect(
      formatHopComparisonLine({ apexM: 48.2, rangeM: 124 }, { apexM: 18.6, rangeM: 54.3 }),
    ).toBe('Anti 48.2 m ↑ / 124 m · Spin 18.6 m ↑ / 54.3 m');
    expect(formatHopComparisonLine({ apexM: 1250, rangeM: 4200 }, undefined)).toBe(
      'Anti 1.25 km ↑ / 4.20 km',
    );
    expect(formatHopComparisonLine(undefined, undefined)).toBe('');
  });

  it('builds asymmetric SVG quadratic Bezier arcs (anti-spin left/taller, spinward right/tighter) and marker points', () => {
    const anti = buildHopArcGeometry(50, 140, 50, 140, 'anti-spin');
    const spin = buildHopArcGeometry(20, 60, 50, 140, 'spinward');

    expect(anti.path.startsWith('M 92.0 42.0 Q ')).toBe(true);
    expect(spin.path.startsWith('M 92.0 42.0 Q ')).toBe(true);
    // Anti-spin sweeps left (-x), spinward sweeps right (+x).
    expect(anti.x1).toBeLessThan(anti.x0);
    expect(spin.x1).toBeGreaterThan(spin.x0);
    // Taller anti-spin arc has smaller SVG Y (higher up) at its control point.
    expect(anti.cy).toBeLessThan(spin.cy);
    expect(anti.x0 - anti.x1).toBeGreaterThan(spin.x1 - spin.x0);

    const startPt = computeHopMarkerPoint(anti, 0);
    const midPt = computeHopMarkerPoint(anti, 0.5);
    const endPt = computeHopMarkerPoint(anti, 1);
    expect(startPt).toEqual({ x: anti.x0, y: anti.y0 });
    expect(endPt).toEqual({ x: anti.x1, y: anti.y1 });
    expect(midPt.y).toBeLessThan(anti.y0);

    // Non-finite inputs stay finite with zero NaN leakage.
    const bad = buildHopArcGeometry(
      Number.NaN,
      Number.POSITIVE_INFINITY,
      0,
      Number.NaN,
      'anti-spin',
    );
    expect(bad.path.includes('NaN')).toBe(false);
    expect(Number.isFinite(bad.x1)).toBe(true);
    expect(Number.isFinite(bad.cy)).toBe(true);
  });

  it('enforces #5106 CSS hygiene (0 !important, 0 .aw-ui[hidden], all 5 Clean View selectors, reduced-motion, forced-colors)', () => {
    expect(CORIOLIS_HOPS_CSS.includes('!important')).toBe(false);
    expect(CORIOLIS_HOPS_CSS.includes('.aw-ui[hidden]')).toBe(false);
    expect(CORIOLIS_HOPS_CSS).toContain('html.aw-clean .aw-panel.aw-p-coriolis-hops');
    expect(CORIOLIS_HOPS_CSS).toContain('body.aw-clean .aw-panel.aw-p-coriolis-hops');
    expect(CORIOLIS_HOPS_CSS).toContain('body:has(.aw-ui.aw-clean) .aw-panel.aw-p-coriolis-hops');
    expect(CORIOLIS_HOPS_CSS).toContain('.aw-ui.aw-clean .aw-panel.aw-p-coriolis-hops');
    expect(CORIOLIS_HOPS_CSS).toContain('.aw-clean .aw-panel.aw-p-coriolis-hops');
    expect(CORIOLIS_HOPS_CSS).toContain('@media (prefers-reduced-motion: reduce)');
    expect(CORIOLIS_HOPS_CSS).toContain('@media (forced-colors: active)');
  });

  it('stays well inside its Rule-9 0.05 ms/call CPU budget for snapshot normalization & SVG arc layout', async () => {
    const sample = {
      active: true,
      effectiveG: 0.42,
      nominalG: 1.0,
      tangentialSpeedMps: -420,
      spinSpeedMps: 1200,
      airborne: true,
      altitudeM: 28.4,
      hopProgress: 0.45,
      hopDirection: 'anti-spin' as const,
      antiSpinHop: { apexM: 48.2, rangeM: 124 },
      spinwardHop: { apexM: 18.6, rangeM: 54.3 },
    };

    const N = 400;
    const m = await measureBudget(() => {
      for (let i = 0; i < N; i++) {
        const d = normalizeCoriolisHopsDetail(sample);
        if (!d) continue;
        formatGravityReadout(d.effectiveG, d.nominalG, d.gRatio);
        formatTangentialSpeedLine(d.tangentialSpeedMps, d.spinSpeedMps);
        formatHopComparisonLine(d.antiSpinHop, d.spinwardHop);
        const a = buildHopArcGeometry(48.2, 124, 48.2, 124, 'anti-spin');
        buildHopArcGeometry(18.6, 54.3, 48.2, 124, 'spinward');
        computeHopMarkerPoint(a, 0.45);
      }
    });

    const perCallRawMs = m.ms / N;
    const perCallNormMs = m.normalisedMs / N;
    console.info(
      `[coriolis-hops-ui node] update raw=${perCallRawMs.toFixed(4)}ms norm=${perCallNormMs.toFixed(4)}ms (runner ${m.runnerFactor.toFixed(2)}x, real budget <= 0.05ms, 10x cap 0.50ms)`,
    );
    // Real per-update CPU budget is <= 0.05 ms; Rule-9 10x shared-CI cap = 0.50 ms.
    expect(perCallNormMs).toBeLessThan(0.5);
  });
});

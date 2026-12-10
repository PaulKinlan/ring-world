import { describe, expect, it } from 'vitest';
import { THERMALS_CSS } from './panel.ts';
import {
  formatAloftSubline,
  formatLiftReadout,
  formatThermalSourceLabel,
  normalizeThermalDetail,
  RING_THERMALS_EVENT,
  RING_THERMALS_READY_EVENT,
  VARIOMETER_FULL_SCALE_MPS,
} from './types.ts';

describe('ring-thermals variometer formatting & sanitization (#173)', () => {
  it('exports stable event names and full-scale constant', () => {
    expect(RING_THERMALS_EVENT).toBe('arcward:ring-thermals');
    expect(RING_THERMALS_READY_EVENT).toBe('arcward:ring-thermals-ready');
    expect(VARIOMETER_FULL_SCALE_MPS).toBe(16);
  });

  it('formats signed lift, sink, calm deadband, and directional arrow glyphs without relying on colour', () => {
    const up = formatLiftReadout(8.4);
    expect(up.text).toBe('+8.4 m/s ↑');
    expect(up.polarity).toBe('lift');
    expect(up.arrow).toBe('↑');
    expect(up.ratio).toBeCloseTo(8.4 / 16, 4);

    const down = formatLiftReadout(-1.2);
    expect(down.text).toBe('-1.2 m/s ↓');
    expect(down.polarity).toBe('sink');
    expect(down.arrow).toBe('↓');
    expect(down.ratio).toBeCloseTo(-1.2 / 16, 4);

    const calm = formatLiftReadout(0.02);
    expect(calm.text).toBe('0.0 m/s ·');
    expect(calm.polarity).toBe('calm');
    expect(calm.ratio).toBe(0);

    expect(formatLiftReadout(Number.NaN).text).toBe('0.0 m/s ·');
    expect(formatLiftReadout(99).ratio).toBe(1);
    expect(formatLiftReadout(-99).ratio).toBe(-1);
  });

  it('formats every thermal source badge cleanly', () => {
    expect(formatThermalSourceLabel('terminator', 'dawn')).toBe('Terminator Dawn');
    expect(formatThermalSourceLabel('terminator', 'dusk')).toBe('Terminator Dusk');
    expect(formatThermalSourceLabel('spire')).toBe('Spire Uplift');
    expect(formatThermalSourceLabel('cascade')).toBe('Rim Cascade');
    expect(formatThermalSourceLabel('waterfall')).toBe('Waterfall Mist');
    expect(formatThermalSourceLabel('none')).toBe('Calm Air');
  });

  it('formats gliding, climb, and vacuum sublines and rejects corrupt event payloads', () => {
    expect(normalizeThermalDetail(null)).toBeNull();
    expect(normalizeThermalDetail('bad')).toBeNull();

    const sanitized = normalizeThermalDetail({
      active: true,
      liftMps: Number.NaN,
      climbMps: Number.POSITIVE_INFINITY,
      source: 'unknown-source',
      terminatorPhase: 'invalid',
      effectiveG: -5,
    });
    expect(sanitized).toEqual({
      active: true,
      visible: true,
      liftMps: 0,
      climbMps: undefined,
      source: 'none',
      terminatorPhase: 'none',
      intensity: undefined,
      gliding: false,
      airspeedMps: undefined,
      effectiveG: 0,
      airDensity: undefined,
    });

    expect(
      formatAloftSubline({
        active: true,
        liftMps: 6,
        source: 'spire',
        gliding: true,
        airspeedMps: 18.2,
        effectiveG: 0.99,
      }),
    ).toBe('Gliding · 18 m/s · 0.99 g');

    expect(
      formatAloftSubline({
        active: true,
        liftMps: 0,
        source: 'none',
        airDensity: 0,
        effectiveG: 0.74,
      }),
    ).toBe('Vacuum · 0.74 g');

    expect(
      formatAloftSubline({
        active: true,
        liftMps: 0,
        source: 'none',
        climbMps: 3.6,
        effectiveG: 1.0,
      }),
    ).toBe('Climb +3.6 m/s · 1.00 g');

    expect(
      formatAloftSubline({
        active: true,
        liftMps: 0,
        source: 'none',
      }),
    ).toBe('');
  });

  it('rejects arrays and inherited keys, folds -0, and caps exponent-sized magnitudes (batch 3 guards)', () => {
    expect(normalizeThermalDetail([])).toBeNull();
    expect(normalizeThermalDetail([{ active: true, liftMps: 4 }])).toBeNull();

    const polluted = Object.create({
      active: true,
      liftMps: 9,
      source: 'spire',
      gliding: true,
    }) as Record<string, unknown>;
    expect(normalizeThermalDetail(polluted)).toMatchObject({
      active: false,
      liftMps: 0,
      source: 'none',
      gliding: false,
    });

    const negZero = normalizeThermalDetail({
      active: true,
      liftMps: -0,
      climbMps: -0,
      intensity: -0,
      airspeedMps: -0,
      effectiveG: -0,
      airDensity: -0,
    });
    for (const key of [
      'liftMps',
      'climbMps',
      'intensity',
      'airspeedMps',
      'effectiveG',
      'airDensity',
    ] as const) {
      expect(Object.is(negZero?.[key], -0), key).toBe(false);
    }

    const huge = normalizeThermalDetail({
      active: true,
      liftMps: 1,
      gliding: true,
      airspeedMps: 1e300,
      effectiveG: 1e300,
    });
    expect(huge?.airspeedMps).toBe(1e9);
    expect(formatAloftSubline(huge as NonNullable<typeof huge>)).not.toMatch(/e\+/);

    // Valid finite input passes through unchanged.
    expect(
      normalizeThermalDetail({
        active: true,
        visible: false,
        liftMps: -3.4,
        climbMps: 2.5,
        source: 'terminator',
        terminatorPhase: 'dusk',
        intensity: 0.6,
        gliding: true,
        airspeedMps: 22,
        effectiveG: 0.98,
        airDensity: 0.7,
      }),
    ).toEqual({
      active: true,
      visible: false,
      liftMps: -3.4,
      climbMps: 2.5,
      source: 'terminator',
      terminatorPhase: 'dusk',
      intensity: 0.6,
      gliding: true,
      airspeedMps: 22,
      effectiveG: 0.98,
      airDensity: 0.7,
    });
  });

  it('guards direct formatters against null and non-number input', () => {
    expect(formatLiftReadout(null as unknown as number)).toEqual({
      text: '0.0 m/s ·',
      polarity: 'calm',
      arrow: '·',
      ratio: 0,
    });
    expect(formatLiftReadout('5' as unknown as number).polarity).toBe('calm');
    expect(formatLiftReadout(-0.04).text).toBe('0.0 m/s ·');
    expect(formatLiftReadout(-0.05).text).toBe('-0.1 m/s ↓');
    expect(formatAloftSubline(null as never)).toBe('');
    expect(formatAloftSubline(undefined as never)).toBe('');
    expect(formatAloftSubline([] as never)).toBe('');
    expect(
      formatAloftSubline(Object.create({ gliding: true, airspeedMps: 25, effectiveG: 1 }) as never),
    ).toBe('');
    expect(
      formatAloftSubline({
        active: true,
        liftMps: 1,
        source: 'spire',
        gliding: true,
        airspeedMps: Number.NaN,
        effectiveG: Number.POSITIVE_INFINITY,
      }),
    ).toBe('Gliding');
    expect(formatThermalSourceLabel(undefined as never)).toBe('Calm Air');

    expect(THERMALS_CSS).not.toContain('!important');
    expect(THERMALS_CSS).toContain('html.aw-clean .aw-panel.aw-p-thermals');
    expect(THERMALS_CSS).toContain('body.aw-clean .aw-panel.aw-p-thermals');
    expect(THERMALS_CSS).toContain('body:has(.aw-ui.aw-clean) .aw-panel.aw-p-thermals');
    expect(THERMALS_CSS).toContain('.aw-ui.aw-clean .aw-panel.aw-p-thermals');
    expect(THERMALS_CSS).toContain('.aw-clean .aw-panel.aw-p-thermals');
    const fcBlock = THERMALS_CSS.slice(THERMALS_CSS.indexOf('@media (forced-colors: active)'));
    expect(fcBlock).toContain('forced-color-adjust: auto');
    expect(fcBlock).toContain('forced-color-adjust: none');
  });
});

import { describe, expect, it } from 'vitest';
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

    expect(normalizeThermalDetail([])).toBeNull();
    expect(formatLiftReadout('5' as unknown as number).text).toBe('0.0 m/s ·');
    expect(formatAloftSubline(null as unknown as Parameters<typeof formatAloftSubline>[0])).toBe(
      '',
    );
    expect(
      formatAloftSubline({
        active: true,
        liftMps: 0,
        source: 'none',
        airDensity: 0,
        effectiveG: Number.NaN,
      }),
    ).toBe('Vacuum · no lift');
    expect(
      formatAloftSubline({
        active: true,
        liftMps: 0,
        source: 'spire',
        gliding: true,
        airspeedMps: Number.NaN,
        effectiveG: Number.POSITIVE_INFINITY,
      }),
    ).toBe('Gliding');
    expect(
      formatAloftSubline({
        active: true,
        liftMps: 0,
        source: 'none',
        climbMps: Number.NaN,
        effectiveG: Number.NaN,
      }),
    ).toBe('');
  });
});

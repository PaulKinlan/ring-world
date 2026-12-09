import { describe, expect, it } from 'vitest';
import {
  clampShadowFlickerHz,
  formatTransitDistanceKm,
  formatTransitDurationS,
  normalizeTransitRideDetail,
  WCAG_MAX_SHADOW_FLICKER_HZ,
} from './types.ts';

describe('ui/panels/transit-ride pure helpers (#1322)', () => {
  it('clamps shadow-square flicker frequency strictly below the 3 Hz WCAG flash limit and zeros it on reduced motion', () => {
    expect(WCAG_MAX_SHADOW_FLICKER_HZ).toBeLessThan(3);
    expect(clampShadowFlickerHz(1.2, false)).toBeCloseTo(1.2, 5);
    expect(clampShadowFlickerHz(12.5, false)).toBe(WCAG_MAX_SHADOW_FLICKER_HZ);
    expect(clampShadowFlickerHz(-2, false)).toBe(0);
    expect(clampShadowFlickerHz(Number.NaN, false)).toBe(0);
    expect(clampShadowFlickerHz(2.4, true)).toBe(0);
  });

  it('normalizes untrusted event payloads, filters invalid stations, and formats units safely', () => {
    expect(normalizeTransitRideDetail(null)).toBeNull();
    expect(normalizeTransitRideDetail('bad')).toBeNull();

    const detail = normalizeTransitRideDetail({
      active: true,
      openDialog: true,
      reducedMotion: false,
      currentStationId: 'hub-0',
      currentStationName: 'Datum Hub',
      stations: [
        {
          id: 'hub-1',
          name: 'Rim North Terminal',
          kind: 'rim-terminal',
          lineIds: [0, 3],
          unlocked: true,
          accessibleFromSurface: true,
          distanceKm: 18420.5,
          direction: 'antispin',
          segmentState: 'intact',
          estimatedRideS: 14.2,
          brokenHops: 0,
        },
        {
          id: 'bad-station',
          kind: 'orbital-teleport',
          distanceKm: -10,
        },
      ],
      routePreview: {
        fromId: 'hub-0',
        toId: 'hub-1',
        direction: 'antispin',
        distanceKm: 18420.5,
        compressedRideS: 14.2,
        brokenHops: 0,
        rimTerminal: true,
        segmentStates: ['intact', 'degraded', 'broken', 'invalid'],
      },
      ride: {
        phase: 'rim-cruise',
        fromName: 'Datum Hub',
        toName: 'Rim North Terminal',
        direction: 'antispin',
        progress: 1.4,
        remainingS: -5,
        totalDurationS: 14.2,
        speedKms: 1297.2,
        effectiveG: 0.002,
        rimWeightless: true,
        shadowBandCount: 7,
        shadowFlickerPhase: 0.5,
        shadowFlickerHz: 9.0,
      },
    });

    expect(detail).not.toBeNull();
    expect(detail?.stations).toHaveLength(1);
    expect(detail?.stations?.[0]?.kind).toBe('rim-terminal');
    expect(detail?.routePreview?.segmentStates).toEqual(['intact', 'degraded', 'broken']);
    expect(detail?.ride?.progress).toBe(1);
    expect(detail?.ride?.remainingS).toBe(0);
    expect(detail?.ride?.shadowFlickerHz).toBe(WCAG_MAX_SHADOW_FLICKER_HZ);

    expect(formatTransitDistanceKm(0.45)).toBe('450 m');
    expect(formatTransitDistanceKm(18420.5)).toBe('18,421 km');
    expect(formatTransitDurationS(14.2)).toBe('14 s');
  });
});

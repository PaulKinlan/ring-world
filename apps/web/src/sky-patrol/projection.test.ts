import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import {
  createProjectedSkyFlyer,
  DEFAULT_SKY_FOV_Y_RAD,
  formatRingBearing,
  formatSkyAltitude,
  formatSkyDistance,
  projectSkyPatrolFlyer,
} from './projection.ts';
import type { SkyPatrolFlyerSample, SkyPatrolObserverPose } from './types.ts';

function makeFlyer(overrides: Partial<SkyPatrolFlyerSample> = {}): SkyPatrolFlyerSample {
  return {
    id: 'test-flyer',
    kind: 'patrol',
    archetype: 'kzin-wing',
    label: 'Kzin-Wing',
    flockId: 'patrol-0',
    speciesKey: 'kzin-wing',
    pos: { ts0: 15, s: 40, u: 0, h: 500 },
    velS: 45,
    velU: 10,
    velH: 0,
    yawRad: 0.2,
    bankRad: 0.25,
    wingSpanM: 16,
    glintStrength: 0.8,
    thermalLiftMps: 2.5,
    distanceM: 1000,
    bearingDeg: 0,
    elevationDeg: 25,
    isFocused: true,
    ...overrides,
  };
}

describe('sky-patrol projection & formatting', () => {
  it('projects flyers ahead of camera into screen coordinates and hides flyers behind camera', () => {
    const { spec } = ringSpecFromName('amber-reach');
    const observer: SkyPatrolObserverPose = {
      pos: { ts0: 0, s: 0, u: 0, h: 10 },
      yawRad: 0,
      pitchRad: 0.2,
      fovYRad: DEFAULT_SKY_FOV_Y_RAD,
    };

    const out = createProjectedSkyFlyer();
    projectSkyPatrolFlyer(
      makeFlyer({ pos: { ts0: 15, s: 0, u: 0, h: 200 } }),
      observer,
      spec,
      1280,
      720,
      out,
    );
    expect(out.visible).toBe(true);
    expect(out.x).toBeCloseTo(640, 0);
    expect(out.y).toBeGreaterThan(0);
    expect(out.y).toBeLessThan(720);
    expect(out.glintRadiusPx).toBeGreaterThan(2);

    // Offset to +u shifts right on screen when yaw = 0 (+s forward, +u right).
    projectSkyPatrolFlyer(
      makeFlyer({ pos: { ts0: 15, s: 0, u: 250, h: 200 } }),
      observer,
      spec,
      1280,
      720,
      out,
    );
    expect(out.visible).toBe(true);
    expect(out.x).toBeGreaterThan(640);

    // Behind observer (`s` negative relative to wrapped seam).
    projectSkyPatrolFlyer(
      makeFlyer({ pos: { ts0: 0, s: 0, u: 0, h: 200 } }),
      { ...observer, pos: { ts0: 20, s: 0, u: 0, h: 10 } },
      spec,
      1280,
      720,
      out,
    );
    expect(out.visible).toBe(false);

    // Degenerate viewport size hides cleanly.
    projectSkyPatrolFlyer(makeFlyer(), observer, spec, 0, 720, out);
    expect(out.visible).toBe(false);
  });

  it('formats bearings, distances, and altitudes defensively', () => {
    expect(formatRingBearing(0)).toBe('000° +S');
    expect(formatRingBearing(359.8)).toBe('000° +S');
    expect(formatRingBearing(90)).toBe('090° +U');
    expect(formatRingBearing(Number.NaN)).toBe('000° +S');

    expect(formatSkyDistance(842.4)).toBe('842 m');
    expect(formatSkyDistance(2_450)).toBe('2.5 km');
    expect(formatSkyDistance(-5)).toBe('0 m');

    expect(formatSkyAltitude(1_420.2)).toBe('1,420 m');
    expect(formatSkyAltitude(-0.1)).toBe('0 m');
    expect(formatSkyAltitude(Number.POSITIVE_INFINITY)).toBe('0 m');
  });

  it('guards NaN wingSpanM/distanceM/glintStrength and clears stale trailVisible on invalid input', () => {
    const { spec } = ringSpecFromName('amber-reach');
    const observer: SkyPatrolObserverPose = {
      pos: { ts0: 0, s: 0, u: 0, h: 10 },
      yawRad: 0,
      pitchRad: 0.2,
      fovYRad: DEFAULT_SKY_FOV_Y_RAD,
    };
    const out = createProjectedSkyFlyer();
    projectSkyPatrolFlyer(
      makeFlyer({
        pos: { ts0: 15, s: 0, u: 0, h: 200 },
        wingSpanM: Number.NaN,
        distanceM: Number.NaN,
        glintStrength: Number.NaN,
        bankRad: Number.NaN,
      }),
      observer,
      spec,
      1280,
      720,
      out,
    );
    expect(out.visible).toBe(true);
    expect(Number.isFinite(out.wingSpanPx)).toBe(true);
    expect(Number.isFinite(out.opacity)).toBe(true);
    expect(Number.isFinite(out.rollRad)).toBe(true);
    expect(Number.isFinite(out.glintRadiusPx)).toBe(true);
    expect(out.trailVisible).toBe(true);

    // Invalid spec must clear BOTH visible and trailVisible on reused `out`.
    projectSkyPatrolFlyer(makeFlyer(), observer, null as never, 1280, 720, out);
    expect(out.visible).toBe(false);
    expect(out.trailVisible).toBe(false);
  });
});

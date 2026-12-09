import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import {
  angularRadiusToPx,
  apparentBandWidthRad,
  archDistanceM,
  archPointVector,
  buildScaleGuideTicks,
  DEFAULT_FOV_Y_RAD,
  EARTH_RADIUS_M,
  earthAngularDiameterRad,
  formatAngleDeg,
  formatMetricDistance,
  MOON_ANGULAR_DIAMETER_RAD,
  type ProjectedPoint,
  projectLocalDir,
  ringScaleSummary,
} from './math.ts';

function presetSpec(id: string) {
  const overrides = presets[id];
  if (!overrides) throw new Error(`missing preset "${id}"`);
  return ringSpecFromName('amber-hollow', overrides).spec;
}

describe('scale-guide geometry & formulas (01-physics-and-scale, #167)', () => {
  it('matches 01-physics-and-scale arch distance, apparent width, and Earth angular diameter across all 5 presets', () => {
    for (const id of ['great', 'orbital', 'tuned', 'small', 'bishop'] as const) {
      const spec = presetSpec(id);
      const summary = ringScaleSummary(spec);

      expect(summary.zenithDistanceM).toBeCloseTo(2 * spec.radiusM, 3);
      expect(summary.zenithApparentWidthRad).toBeCloseTo(
        2 * Math.atan(spec.widthM / (4 * spec.radiusM)),
        9,
      );
      expect(summary.zenithEarthAngularRad).toBeCloseTo(
        2 * Math.atan(EARTH_RADIUS_M / (2 * spec.radiusM)),
        9,
      );
      expect(summary.zenithMoonRatio).toBeCloseTo(
        summary.zenithApparentWidthRad / MOON_ANGULAR_DIAMETER_RAD,
        9,
      );
      expect(summary.habitableEarths).toBeGreaterThan(0);

      const ticks = buildScaleGuideTicks(spec);
      // 4 elevations * 2 sides (+s / -s) + 1 zenith = 9 ticks
      expect(ticks).toHaveLength(9);
      const zenith = ticks.find((t) => t.id === 'zenith');
      expect(zenith?.distanceM).toBeCloseTo(2 * spec.radiusM, 3);
      const t45 = ticks.find((t) => t.id === 'p45');
      expect(t45?.distanceM).toBeCloseTo(Math.SQRT2 * spec.radiusM, 3);
    }

    // Great ring: ~3M Earths habitable area, zenith arch narrower than Moon? ~0.6x Moon (~0.3 deg).
    const great = ringScaleSummary(presetSpec('great'));
    expect(great.habitableEarths).toBeGreaterThan(1_000_000);
    expect(great.zenithMoonRatio).toBeGreaterThan(0.3);
    expect(great.zenithMoonRatio).toBeLessThan(1.5);

    // Bishop ring: much wider apparent arch (> 10x Moon) and Earth larger than Moon at zenith.
    const bishop = ringScaleSummary(presetSpec('bishop'));
    expect(bishop.zenithMoonRatio).toBeGreaterThan(10);
    expect(bishop.zenithEarthAngularRad).toBeGreaterThan(MOON_ANGULAR_DIAMETER_RAD);
  });

  it('projects local-frame arch vectors matching camera.ts yaw/pitch/FOV conventions', () => {
    const out: ProjectedPoint = { x: 0, y: 0, visible: false };
    // Looking straight along +s at pitch = 45 deg: the 45 deg (+s) arch point projects to screen centre.
    const [dx, dy, dz] = archPointVector(1_000_000, Math.PI / 2, 1, 0);
    projectLocalDir(dx, dy, dz, 0, Math.PI / 4, DEFAULT_FOV_Y_RAD, 1280, 720, out);
    expect(out.visible).toBe(true);
    expect(out.x).toBeCloseTo(640, 1);
    expect(out.y).toBeCloseTo(360, 1);

    // Point behind camera is culled.
    const [bx, by, bz] = archPointVector(1_000_000, Math.PI / 2, -1, 0);
    projectLocalDir(bx, by, bz, 0, Math.PI / 4, DEFAULT_FOV_Y_RAD, 1280, 720, out);
    expect(out.visible).toBe(false);

    // 0.5 deg Moon radius at 60 deg vertical FOV on 720 px height is ~2.7 px radius (~5.4 px diameter).
    const moonR = angularRadiusToPx(0.5 * MOON_ANGULAR_DIAMETER_RAD, DEFAULT_FOV_Y_RAD, 720);
    expect(moonR).toBeGreaterThan(2);
    expect(moonR).toBeLessThan(4);
  });

  it('formats distances, angles, and small-value edge cases cleanly', () => {
    expect(formatMetricDistance(12_500)).toBe('13 km');
    expect(formatMetricDistance(2_000_000)).toBe('2,000 km');
    expect(formatMetricDistance(30_000_000_000)).toBe('30.0M km');
    expect(formatMetricDistance(300_000_000_000)).toBe('2.01 AU');
    expect(formatAngleDeg((12.34 * Math.PI) / 180)).toBe('12.3°');
    expect(formatAngleDeg((0.5 * Math.PI) / 180)).toBe('0.50°');
    expect(formatAngleDeg((0.1 * Math.PI) / 180)).toBe('6.0′');
    expect(archDistanceM(1000, 0)).toBe(0);
    expect(apparentBandWidthRad(100, 0)).toBe(0);
    expect(earthAngularDiameterRad(0)).toBe(0);
  });

  it('guards non-finite inputs, invalid FOV boundaries, and float64 overflow (#2022)', () => {
    expect(archDistanceM(Number.NaN, 1)).toBe(0);
    expect(archDistanceM(1000, Number.POSITIVE_INFINITY)).toBe(0);
    expect(apparentBandWidthRad(Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY)).toBe(0);
    expect(earthAngularDiameterRad(Number.NaN)).toBe(0);

    // Invalid FOV (>= pi, <= 0, NaN) must return 0 / visible=false without NaN or negative px
    expect(angularRadiusToPx(0.01, Math.PI, 720)).toBe(0);
    expect(angularRadiusToPx(0.01, Math.PI * 1.5, 720)).toBe(0);
    expect(angularRadiusToPx(0.01, Number.NaN, 720)).toBe(0);

    const out: ProjectedPoint = { x: 123, y: 456, visible: true };
    projectLocalDir(1, 0, 0, 0, 0, Math.PI, 1280, 720, out);
    expect(out.visible).toBe(false);
    expect(out.x).toBe(0);
    expect(out.y).toBe(0);

    // Extreme dx = 1e308 overflow in wClip must cull cleanly without NaN
    projectLocalDir(1e308, 1e308, 1e308, 0, 0, DEFAULT_FOV_Y_RAD, 1280, 720, out);
    expect(out.visible).toBe(false);
    expect(Number.isFinite(out.x)).toBe(true);
    expect(Number.isFinite(out.y)).toBe(true);

    // Non-finite archPointVector & degenerate RingSpec summary stay finite
    const vec = archPointVector(Number.NaN, Number.POSITIVE_INFINITY, 1, Number.NaN);
    expect(vec).toEqual([0, 0, 0]);

    const badSpec = {
      ...presetSpec('small'),
      circumferenceM: Number.NaN,
      widthM: Number.POSITIVE_INFINITY,
      radiusM: -100,
    };
    const summary = ringScaleSummary(badSpec);
    expect(Number.isFinite(summary.habitableEarths)).toBe(true);
    expect(Number.isFinite(summary.zenithDistanceM)).toBe(true);
    expect(summary.headline.includes('NaN')).toBe(false);

    // Negative zero never formats as "-0.0 km", nullish spec ticks return [], and nullish out does not throw.
    expect(formatMetricDistance(-0)).toBe('0.0 km');
    expect(formatMetricDistance(0)).toBe('0.0 km');
    expect(buildScaleGuideTicks(null as unknown as typeof badSpec)).toEqual([]);
    const nullOutRes = projectLocalDir(
      1,
      0,
      0,
      0,
      0,
      DEFAULT_FOV_Y_RAD,
      1280,
      720,
      null as unknown as ProjectedPoint,
    );
    expect(nullOutRes.visible).toBe(false);
  });
});

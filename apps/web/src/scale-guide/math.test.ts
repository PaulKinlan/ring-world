import { presets, ringSpecFromName } from '@arcward/ringspec';
import { listWorldGenerators } from '@arcward/worldgen';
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
  formatScaleGuideGeneratorLabel,
  hasCuratedScaleGuideGenerator,
  MAX_SCALE_GUIDE_LABEL_CHARS,
  MOON_ANGULAR_DIAMETER_RAD,
  type ProjectedPoint,
  projectLocalDir,
  resolveScaleGuideOptionBPairs,
  ringScaleSummary,
  SCALE_GUIDE_GENERATOR_LABELS,
  sanitizeScaleGuideLabel,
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

  it("pins 26/26 live worldgen labels with Object.hasOwn safety and O'Neill Option B 3L+3W habitable land honesty", () => {
    const live = listWorldGenerators();
    expect(live.length).toBeGreaterThanOrEqual(26);
    for (const g of live) {
      expect(hasCuratedScaleGuideGenerator(g.id)).toBe(true);
      expect(Object.hasOwn(SCALE_GUIDE_GENERATOR_LABELS, g.id)).toBe(true);
      expect(formatScaleGuideGeneratorLabel(g.id).length).toBeGreaterThan(2);
    }

    // Prototype keys never collide with Object.prototype; 27+ future IDs title-case cleanly
    for (const protoKey of ['toString', 'constructor', '__proto__', 'valueOf']) {
      expect(hasCuratedScaleGuideGenerator(protoKey)).toBe(false);
      expect(typeof formatScaleGuideGeneratorLabel(protoKey)).toBe('string');
    }
    expect(formatScaleGuideGeneratorLabel('future-obsidian-arch-v2')).toBe('Future Obsidian Arch');

    // Option B bands=6, odd bands=3, and defaulted/NaN bands on ends='caps' + oneill-banded-v1 -> 3 pairs (50% land)
    const baseCyl = {
      ...presetSpec('bishop'),
      ends: 'caps' as const,
      radiusM: 3_200,
      widthM: 32_000,
      circumferenceM: 20_480,
      generator: 'oneill-banded-v1',
    };
    const explicitA = { ...baseCyl, bands: 1 };
    const defaultedB = { ...baseCyl, bands: undefined };
    const nanB = { ...baseCyl, bands: Number.NaN, generator: 'ONEILL-BANDED-V1' };
    const oddB = { ...baseCyl, bands: 3 };
    const evenB = { ...baseCyl, bands: 6 };

    expect(resolveScaleGuideOptionBPairs(defaultedB)).toBe(3);
    expect(resolveScaleGuideOptionBPairs(nanB)).toBe(3);
    expect(resolveScaleGuideOptionBPairs(oddB)).toBe(3);
    expect(resolveScaleGuideOptionBPairs(evenB)).toBe(3);
    expect(resolveScaleGuideOptionBPairs(explicitA)).toBe(0);
    expect(resolveScaleGuideOptionBPairs({ ...defaultedB, ends: 'rim' })).toBe(0);

    const sumA = ringScaleSummary(explicitA);
    const sumB = ringScaleSummary(defaultedB);
    expect(sumA.optionBBandPairs).toBe(0);
    expect(sumA.habitableLandFraction).toBe(1);
    expect(sumB.optionBBandPairs).toBe(3);
    expect(sumB.habitableLandFraction).toBe(0.5);
    expect(sumB.habitableEarths).toBeCloseTo(sumA.habitableEarths * 0.5, 9);
    expect(sumB.headline).toContain("O'Neill 3L+3W");
  });

  it('v3: guards Float64 overflow in archDistanceM/ringScaleSummary/archPointVector, rejects array/null specs & strips C0/DEL/C1 labels', () => {
    // 1. Extreme radiusM = 1e308 overflow in archDistanceM & archPointVector stays finite (zero Infinity/-0).
    expect(archDistanceM(1e308, Math.PI)).toBe(0);
    const vecHuge = archPointVector(1e308, Math.PI, 1, -0);
    expect(vecHuge.every((v) => Number.isFinite(v) && !Object.is(v, -0))).toBe(true);

    // 2. Factored division prevents premature intermediate C * W overflow on huge finite dimensions.
    const hugeAreaSpec = {
      ...presetSpec('great'),
      circumferenceM: 1e160,
      widthM: 1e160,
      radiusM: 1e159,
    };
    const hugeSum = ringScaleSummary(hugeAreaSpec);
    expect(Number.isFinite(hugeSum.habitableEarths)).toBe(true);
    expect(hugeSum.habitableEarths).toBeGreaterThan(0);

    // 3. Array/null specs degrade safely to finite zero summary.
    const arrSum = ringScaleSummary([] as unknown as ReturnType<typeof presetSpec>);
    expect(arrSum.habitableEarths).toBe(0);
    expect(arrSum.zenithDistanceM).toBe(0);

    // 4. Control-char & length sanitization on custom generator IDs.
    expect(sanitizeScaleGuideLabel('Bio\x00\x1b\u0085Fjord')).toBe('Bio Fjord');
    expect(sanitizeScaleGuideLabel('x'.repeat(200)).length).toBe(MAX_SCALE_GUIDE_LABEL_CHARS);
    const formatted = formatScaleGuideGeneratorLabel('custom\x00-crystal\u009b-spire-v3');
    expect(formatted).toBe('Custom Crystal Spire');
  });
});

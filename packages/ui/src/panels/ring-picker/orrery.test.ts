import { describe, expect, it } from 'vitest';
import { formatLength } from '../../format.ts';
import {
  computeOrreryGeometry,
  formatArchAngularWidth,
  ORRERY_CENTER,
  ORRERY_RING_R,
} from './orrery.ts';

describe('ring-picker Pocket Orrery geometry (#177)', () => {
  it('computes exact circle chord geometry on arch hits and narrower apparent angle on great vs bishop', () => {
    const great = { radiusM: 1.53e11, widthM: 1.6e6 };
    const bishop = { radiusM: 1.0e6, widthM: 5.0e5 };

    // Aiming at phi = 90 deg (pitch = 45 deg, yaw = 0 deg) hits at distance = sqrt(2) * R.
    const gHit = computeOrreryGeometry(great, 0.5, [0, 45], formatLength);
    expect(gHit.hitsArch).toBe(true);
    expect(gHit.chordDistanceM ?? 0).toBeCloseTo(great.radiusM * Math.SQRT2, -6);
    expect(gHit.archPhiDeg ?? 0).toBeCloseTo(90, 5);
    expect(gHit.rayEndX).toBeCloseTo(ORRERY_CENTER + ORRERY_RING_R, 4);
    expect(gHit.rayEndY).toBeCloseTo(ORRERY_CENTER, 4);
    expect(gHit.daylight).toBeCloseTo(1, 5);
    expect(gHit.summary).toContain('Arch +90°');

    const bHit = computeOrreryGeometry(bishop, 0.5, [0, 45], formatLength);
    expect(bHit.hitsArch).toBe(true);
    expect(bHit.archApparentWidthDeg).toBeGreaterThan(gHit.archApparentWidthDeg * 1000);
    expect(formatArchAngularWidth(bHit.archApparentWidthDeg)).toBe('20.0°');
    expect(bHit.summary).toContain('20.0° wide');
  });

  it('misses the arch when looking sideways past a narrow ring rim and tracks day phase cleanly', () => {
    const narrow = { radiusM: 1.53e11, widthM: 1.6e6 };
    const miss = computeOrreryGeometry(narrow, 0, [90, 30], formatLength);
    expect(miss.hitsArch).toBe(false);
    expect(miss.chordDistanceM).toBeNull();
    expect(miss.daylight).toBeCloseTo(0, 5);
    expect(miss.summary).toContain('at antipode');
  });

  it('guards non-finite dayFraction, look angles, and ring dimensions without producing NaN coords', () => {
    const g = computeOrreryGeometry(
      { radiusM: Number.POSITIVE_INFINITY, widthM: Number.POSITIVE_INFINITY },
      Number.NaN,
      [Number.NaN, Number.POSITIVE_INFINITY],
      formatLength,
    );
    expect(Number.isFinite(g.observerX)).toBe(true);
    expect(Number.isFinite(g.observerY)).toBe(true);
    expect(Number.isFinite(g.rayEndX)).toBe(true);
    expect(Number.isFinite(g.rayEndY)).toBe(true);
    expect(Number.isFinite(g.phaseX)).toBe(true);
    expect(Number.isFinite(g.phaseY)).toBe(true);
    expect(Number.isFinite(g.daylight)).toBe(true);
    expect(g.archApparentWidthDeg).toBe(0);
    expect(g.summary).not.toContain('NaN');

    // Nullish ring, extreme radius overflow, and throwing custom formatter degrade cleanly.
    const nullRing = computeOrreryGeometry(
      null as unknown as { radiusM: number; widthM: number },
      0.5,
      [0, 45],
    );
    expect(Number.isFinite(nullRing.rayEndX)).toBe(true);
    expect(nullRing.summary).not.toContain('NaN');

    const overflowRing = computeOrreryGeometry(
      { radiusM: 1.5e308, widthM: 1e307 },
      0.5,
      [0, 45],
      formatLength,
    );
    expect(overflowRing.hitsArch).toBe(false);
    expect(overflowRing.chordDistanceM).toBeNull();
    expect(overflowRing.summary).not.toContain('Infinity');

    const throwingFmt = computeOrreryGeometry({ radiusM: 1e6, widthM: 5e5 }, 0.5, [0, 45], () => {
      throw new Error('fmt boom');
    });
    expect(throwingFmt.hitsArch).toBe(true);
    expect(throwingFmt.summary).toContain('Arch +90°');
  });

  it('promotes 59.95+ arcmin/arcsec cleanly, avoids 2*R antipode overflow, and guards non-array look / blank formatDist', () => {
    expect(formatArchAngularWidth(0.99999)).toBe('1.0°');
    expect(formatArchAngularWidth(59.96 / 3600)).toBe("1.0'");
    expect(formatArchAngularWidth(30 / 3600)).toBe('30.0"');

    // Extreme radius where `2 * R` overflows Infinity still computes finite antipode angular width.
    const huge = computeOrreryGeometry({ radiusM: 1.5e308, widthM: 1e307 }, 0.5, [0, 45]);
    expect(huge.archApparentWidthDeg).toBeGreaterThan(1.5);
    expect(huge.summary).toContain('1.9° wide at antipode');

    // Non-array look & blank/non-string custom formatter degrade cleanly without NaN or "undefined".
    const weirdLook = computeOrreryGeometry(
      { radiusM: 1e6, widthM: 5e5 },
      0.5,
      '90' as unknown as [number, number],
    );
    expect(Number.isFinite(weirdLook.rayEndX)).toBe(true);
    expect(Number.isFinite(weirdLook.rayEndY)).toBe(true);

    const blankFmt = computeOrreryGeometry(
      { radiusM: 1e6, widthM: 5e5 },
      0.5,
      [0, 45],
      () => '   ',
    );
    expect(blankFmt.summary).toMatch(/Arch \+90° · \d+ m · 20\.0° wide/);

    const nonStrFmt = computeOrreryGeometry(
      { radiusM: 1e6, widthM: 5e5 },
      0.5,
      [0, 45],
      (() => undefined) as unknown as (m: number) => string,
    );
    expect(nonStrFmt.summary).not.toContain('undefined');

    // Rejects array / prototype-inherited ring dimensions and normalizes -0 daylight.
    const inheritedRing = computeOrreryGeometry(
      Object.create({ radiusM: 1e6, widthM: 5e5 }) as { radiusM: number; widthM: number },
      -0,
      [0, 45],
    );
    expect(inheritedRing.hitsArch).toBe(false);
    expect(inheritedRing.archApparentWidthDeg).toBe(0);
    expect(Object.is(inheritedRing.daylight, 0)).toBe(true);
  });
});

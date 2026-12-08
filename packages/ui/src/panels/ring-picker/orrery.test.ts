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
    expect(Number.isFinite(g.archApparentWidthDeg)).toBe(true);
    expect(g.summary).not.toContain('NaN');
  });
});

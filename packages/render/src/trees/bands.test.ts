// CPU unit tests for tree LOD band selection, rank-sorted prefix thinning, and cover-preserving cross-fades.
import { describe, expect, it } from 'vitest';
import {
  BAND_FADE_FRACTION,
  evaluateTreeBands,
  IMPOSTOR_FAR_KEEP,
  IMPOSTOR_FAR_SCALE,
  IMPOSTOR_MID_KEEP,
  IMPOSTOR_MID_SCALE,
  impostorPrefixCount,
  prefixCountForFraction,
  selectTileBands,
  treeBandDistances,
} from './bands.ts';

describe('treeBandDistances', () => {
  it('matches spec ranges on high quality with 20% tail cross-fades', () => {
    const b = treeBandDistances('high');
    expect(b.fullEndM).toBe(120);
    expect(b.fullFadeStartM).toBeCloseTo(120 * (1 - BAND_FADE_FRACTION), 6);
    expect(b.simpleEndM).toBe(500);
    expect(b.simpleFadeStartM).toBeCloseTo(500 * (1 - BAND_FADE_FRACTION), 6);
    expect(b.impostorDenseEndM).toBe(1000);
    expect(b.impostorDenseFadeStartM).toBeCloseTo(800, 6);
    expect(b.impostorMidEndM).toBe(1800);
    expect(b.impostorMidFadeStartM).toBeCloseTo(1440, 6);
    expect(b.impostorEndM).toBe(3000);
    expect(b.impostorFadeStartM).toBeCloseTo(3000 * (1 - BAND_FADE_FRACTION), 6);
    expect(b.fullFadeStartM).toBeLessThan(b.fullEndM);
    expect(b.fullEndM).toBeLessThan(b.simpleFadeStartM);
    expect(b.simpleFadeStartM).toBeLessThan(b.simpleEndM);
    expect(b.simpleEndM).toBeLessThan(b.impostorDenseFadeStartM);
    expect(b.impostorDenseFadeStartM).toBeLessThan(b.impostorDenseEndM);
    expect(b.impostorDenseEndM).toBeLessThan(b.impostorMidFadeStartM);
    expect(b.impostorMidFadeStartM).toBeLessThan(b.impostorMidEndM);
    expect(b.impostorMidEndM).toBeLessThan(b.impostorFadeStartM);
    expect(b.impostorFadeStartM).toBeLessThan(b.impostorEndM);
  });

  it('halves every distance on low quality', () => {
    const hi = treeBandDistances('high');
    const lo = treeBandDistances('low');
    expect(lo.fullFadeStartM).toBeCloseTo(hi.fullFadeStartM * 0.5, 6);
    expect(lo.fullEndM).toBeCloseTo(hi.fullEndM * 0.5, 6);
    expect(lo.simpleFadeStartM).toBeCloseTo(hi.simpleFadeStartM * 0.5, 6);
    expect(lo.simpleEndM).toBeCloseTo(hi.simpleEndM * 0.5, 6);
    expect(lo.impostorDenseFadeStartM).toBeCloseTo(hi.impostorDenseFadeStartM * 0.5, 6);
    expect(lo.impostorDenseEndM).toBeCloseTo(hi.impostorDenseEndM * 0.5, 6);
    expect(lo.impostorMidFadeStartM).toBeCloseTo(hi.impostorMidFadeStartM * 0.5, 6);
    expect(lo.impostorMidEndM).toBeCloseTo(hi.impostorMidEndM * 0.5, 6);
    expect(lo.impostorFadeStartM).toBeCloseTo(hi.impostorFadeStartM * 0.5, 6);
    expect(lo.impostorEndM).toBeCloseTo(hi.impostorEndM * 0.5, 6);
  });
});

describe('prefix thinning and tile band overlap', () => {
  it('computes safe inclusive prefix counts matching rankNorm = i / totalCount', () => {
    expect(prefixCountForFraction(0, 0.5)).toBe(0);
    expect(prefixCountForFraction(100, 1)).toBe(100);
    expect(prefixCountForFraction(100, IMPOSTOR_MID_KEEP)).toBe(50);
    expect(prefixCountForFraction(100, IMPOSTOR_FAR_KEEP)).toBe(20);
    // Odd count: index 50 has rankNorm 50/101 < 0.5, so ceiling includes every rankNorm < fraction.
    const c50 = prefixCountForFraction(101, IMPOSTOR_MID_KEEP);
    expect(c50).toBe(51);
    expect((c50 - 1) / 101).toBeLessThan(IMPOSTOR_MID_KEEP);
    expect(c50 / 101).toBeGreaterThanOrEqual(IMPOSTOR_MID_KEEP);
  });

  it('thins tile prefixes to 100%, 50%, then 20% beyond dense and mid cutoffs', () => {
    const hi = treeBandDistances('high');
    expect(impostorPrefixCount(1000, 500, hi)).toBe(1000);
    expect(impostorPrefixCount(1000, 999.9, hi)).toBe(1000);
    expect(impostorPrefixCount(1000, 1000, hi)).toBe(500);
    expect(impostorPrefixCount(1000, 1799.9, hi)).toBe(500);
    expect(impostorPrefixCount(1000, 1800, hi)).toBe(200);
    expect(impostorPrefixCount(1000, 3000, hi)).toBe(0);
  });

  it('selects overlapping band masks across tile [minDist, maxDist] intervals', () => {
    const hi = treeBandDistances('high');
    // Underfoot tile spans 0..256 m -> overlaps full mesh (0..120) and simplified (96..500).
    const near = selectTileBands(0, 256, 800, hi);
    expect(near.full).toBe(true);
    expect(near.simple).toBe(true);
    expect(near.impostor).toBe(false);
    expect(near.activePrefix).toBe(800);

    // Mid-far tile strictly inside 50% impostor zone (1050..1350 m).
    const midFar = selectTileBands(1050, 1350, 800, hi);
    expect(midFar.full).toBe(false);
    expect(midFar.simple).toBe(false);
    expect(midFar.impostor).toBe(true);
    expect(midFar.activePrefix).toBe(400);

    // Far tile strictly inside 20% impostor zone (2000..2300 m).
    const far = selectTileBands(2000, 2300, 800, hi);
    expect(far.impostor).toBe(true);
    expect(far.activePrefix).toBe(160);

    // Beyond 3 km (or empty tile) -> excluded completely.
    expect(selectTileBands(3001, 3300, 800, hi).bandMask).toBe(0);
    expect(selectTileBands(0, 200, 0, hi).bandMask).toBe(0);
  });
});

describe('evaluateTreeBands cross-fade and area conservation', () => {
  it('sums complementary weights to 1.0 across full->simple and simple->impostor transitions', () => {
    const b = treeBandDistances('high');
    for (let d = 96; d <= 120; d += 2) {
      const ev = evaluateTreeBands(d, 0.75, b);
      expect(ev.fullWeight + ev.simpleWeight).toBeCloseTo(1, 5);
      expect(ev.impostorWeight).toBe(0);
    }
    for (let d = 400; d <= 500; d += 5) {
      const ev = evaluateTreeBands(d, 0.75, b);
      expect(ev.fullWeight).toBe(0);
      expect(ev.simpleWeight + ev.impostorWeight).toBeCloseTo(1, 5);
      expect(ev.impostorScale).toBeCloseTo(1, 5);
    }
  });

  it('preserves exact expected projected canopy area (= 1.0) during 100% -> 50% -> 20% thinning', () => {
    const b = treeBandDistances('high');
    const samples = 1000;
    for (const d of [600, 800, 850, 900, 950, 1000, 1300, 1440, 1560, 1620, 1740, 1800, 2400]) {
      let totalArea = 0;
      for (let i = 0; i < samples; i++) {
        const rankNorm = (i + 0.5) / samples;
        const ev = evaluateTreeBands(d, rankNorm, b);
        totalArea += ev.impostorWeight * ev.impostorScale * ev.impostorScale;
      }
      expect(totalArea / samples).toBeCloseTo(1.0, 2);
    }
    const keptFar = evaluateTreeBands(2100, 0.1, b);
    expect(keptFar.impostorScale).toBeCloseTo(IMPOSTOR_FAR_SCALE, 5);
    expect(evaluateTreeBands(2100, 0.35, b).impostorWeight).toBe(0);
    expect(evaluateTreeBands(1200, 0.35, b).impostorScale).toBeCloseTo(IMPOSTOR_MID_SCALE, 5);
    expect(evaluateTreeBands(1200, 0.75, b).impostorWeight).toBe(0);
    expect(evaluateTreeBands(2700, 0.1, b).impostorWeight).toBeCloseTo(0.5, 5);
    expect(evaluateTreeBands(3000, 0.1, b).impostorWeight).toBe(0);
  });
});

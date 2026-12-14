// CPU unit tests for tree LOD band selection, rank-sorted prefix thinning, and cover-preserving cross-fades.
import { describe, expect, it } from 'vitest';
import {
  AGL_ASCEND_ALPHA,
  AGL_ASCEND_SNAP_M,
  AGL_DESCEND_ALPHA,
  AGL_DESCEND_SNAP_M,
  advanceSmoothedAglM,
  altitudeBandFactor,
  BAND_FADE_FRACTION,
  evaluateTreeBands,
  FLY_ALTITUDE_FULL_M,
  FLY_ALTITUDE_START_M,
  IMPOSTOR_BAND_END_FLY_HIGH_M,
  IMPOSTOR_FAR_KEEP,
  IMPOSTOR_FAR_SCALE,
  IMPOSTOR_MID_KEEP,
  IMPOSTOR_MID_SCALE,
  IMPOSTOR_ULTRA_KEEP,
  IMPOSTOR_ULTRA_SCALE,
  impostorPrefixCount,
  type MutableTreeBandDistances,
  prefixCountForFraction,
  selectTileBands,
  treeBandDistances,
  treeBandDistancesInto,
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

  it('keeps constant 1.0x world scale (zero shrinking/growing) while smoothly dithering 100% -> 50% -> 20% -> 0%', () => {
    const b = treeBandDistances('high');
    const samples = 1000;
    let prevDensity = 1.0;
    for (const d of [600, 800, 900, 1000, 1300, 1440, 1620, 1800, 2400, 2700, 3000]) {
      let totalWeight = 0;
      for (let i = 0; i < samples; i++) {
        const rankNorm = (i + 0.5) / samples;
        const ev = evaluateTreeBands(d, rankNorm, b);
        expect(ev.impostorScale).toBe(1);
        totalWeight += ev.impostorWeight;
      }
      const meanDensity = totalWeight / samples;
      expect(meanDensity).toBeLessThanOrEqual(prevDensity + 1e-6);
      prevDensity = meanDensity;
    }
    const keptFar = evaluateTreeBands(2100, 0.1, b);
    expect(keptFar.impostorScale).toBe(IMPOSTOR_FAR_SCALE);
    expect(keptFar.impostorScale).toBe(1);
    expect(keptFar.impostorWeight).toBe(1);
    expect(evaluateTreeBands(2100, 0.35, b).impostorWeight).toBe(0);
    expect(evaluateTreeBands(1200, 0.35, b).impostorScale).toBe(IMPOSTOR_MID_SCALE);
    expect(evaluateTreeBands(1200, 0.35, b).impostorScale).toBe(1);
    expect(evaluateTreeBands(1200, 0.75, b).impostorWeight).toBe(0);
    expect(evaluateTreeBands(2700, 0.1, b).impostorWeight).toBeCloseTo(0.5, 5);
    expect(evaluateTreeBands(3000, 0.1, b).impostorWeight).toBe(0);
  });

  it('expands impostor skirt smoothly when flying at constant 1.0x world scale with 4-tier dither thinning', () => {
    expect(altitudeBandFactor(Number.NaN)).toBe(0);
    expect(altitudeBandFactor(-50)).toBe(0);
    expect(altitudeBandFactor(FLY_ALTITUDE_START_M)).toBe(0);
    expect(altitudeBandFactor(FLY_ALTITUDE_FULL_M)).toBe(1);
    expect(altitudeBandFactor(1200)).toBe(1);
    // Sub-linear sqrt(t) aerial extension ramps up mid-altitude Band 1 support smoothly with advanceSmoothedAglM.
    expect(altitudeBandFactor(40)).toBeGreaterThan(0.2);
    expect(altitudeBandFactor(40)).toBeLessThan(0.3);
    expect(altitudeBandFactor((FLY_ALTITUDE_START_M + FLY_ALTITUDE_FULL_M) * 0.5)).toBeCloseTo(
      Math.SQRT1_2,
      6,
    );

    // Ground baseline stays bit-identical for aglM <= 25 m with ultra tier disabled.
    const ground = treeBandDistances('high', 0);
    expect(treeBandDistances('high', 20)).toBe(ground);
    expect(ground.impostorUltraEndM).toBe(0);

    // Monotonic aerial extension across flying altitudes on both high and low tiers.
    let prevEnd = ground.impostorEndM;
    for (const agl of [40, 80, 150, 250, 300, 600]) {
      const b = treeBandDistances('high', agl);
      expect(b.impostorEndM).toBeGreaterThanOrEqual(prevEnd);
      expect(b.impostorMidEndM).toBeLessThan(b.impostorUltraFadeStartM);
      expect(b.impostorUltraFadeStartM).toBeLessThan(b.impostorUltraEndM);
      expect(b.impostorUltraEndM).toBeLessThanOrEqual(b.impostorEndM);
      expect(b.impostorFadeStartM).toBeLessThan(b.impostorEndM);
      const lo = treeBandDistances('low', agl);
      expect(lo.impostorEndM).toBeCloseTo(b.impostorEndM * 0.5, 6);
      prevEnd = b.impostorEndM;
    }

    // Full flying boost reaches 5.2 km on high (2.6 km on low) with 10% ultra-far prefix thinning.
    const fly = treeBandDistances('high', 400);
    expect(fly.impostorEndM).toBe(IMPOSTOR_BAND_END_FLY_HIGH_M);
    expect(fly.impostorFadeStartM).toBeCloseTo(IMPOSTOR_BAND_END_FLY_HIGH_M * 0.75, 6);
    expect(impostorPrefixCount(1000, fly.impostorUltraEndM, fly)).toBe(
      Math.round(1000 * IMPOSTOR_ULTRA_KEEP),
    );
    expect(impostorPrefixCount(1000, fly.impostorEndM, fly)).toBe(0);

    // Allocation-free scratch variant matches treeBandDistances identically.
    const scratch: MutableTreeBandDistances = {
      fullFadeStartM: 0,
      fullEndM: 0,
      simpleFadeStartM: 0,
      simpleEndM: 0,
      impostorDenseFadeStartM: 0,
      impostorDenseEndM: 0,
      impostorMidFadeStartM: 0,
      impostorMidEndM: 0,
      impostorUltraFadeStartM: 0,
      impostorUltraEndM: 0,
      impostorFadeStartM: 0,
      impostorEndM: 0,
    };
    expect(treeBandDistancesInto('high', 150, scratch)).toEqual(treeBandDistances('high', 150));

    // Constant 1.0x world scale across every distance and rank (zero tree shrinking/growing)
    // with strictly monotonic 100% -> 50% -> 20% -> 10% -> 0% dither thinning.
    const samples = 1000;
    let prevDensity = 1.0;
    for (const d of [900, 1440, 1800, 2240, 2800, 3040, 3420, 3800, 3900, 4550, 5200]) {
      let totalWeight = 0;
      for (let i = 0; i < samples; i++) {
        const rankNorm = (i + 0.5) / samples;
        const ev = evaluateTreeBands(d, rankNorm, fly);
        expect(ev.impostorScale).toBe(1);
        totalWeight += ev.impostorWeight;
      }
      const meanDensity = totalWeight / samples;
      expect(meanDensity).toBeLessThanOrEqual(prevDensity + 1e-6);
      prevDensity = meanDensity;
    }
    const ultraKept = evaluateTreeBands(3850, 0.05, fly);
    expect(ultraKept.impostorScale).toBe(IMPOSTOR_ULTRA_SCALE);
    expect(ultraKept.impostorScale).toBe(1);
    expect(ultraKept.impostorWeight).toBe(1);
    expect(evaluateTreeBands(3850, 0.15, fly).impostorWeight).toBe(0);
    // Smooth linear dissolve across the outer 25% horizon band (3900..5200 m).
    const midFadeDist = 0.5 * (fly.impostorFadeStartM + fly.impostorEndM);
    expect(evaluateTreeBands(midFadeDist, 0.05, fly).impostorWeight).toBeCloseTo(0.5, 5);
    expect(evaluateTreeBands(fly.impostorEndM, 0.05, fly).impostorWeight).toBe(0);
  });

  it('smooths camera AGL with asymmetric hysteresis so flying over ridges, valleys, or lakes never snaps canopies', () => {
    // First frame initializes directly, clamping negative / NaN to 0.
    expect(advanceSmoothedAglM(0, false, 180)).toBe(180);
    expect(advanceSmoothedAglM(100, false, Number.NaN)).toBe(0);
    expect(advanceSmoothedAglM(100, false, -20)).toBe(0);

    // Moderate ascent (<= AGL_ASCEND_SNAP_M) climbs smoothly via AGL_ASCEND_ALPHA.
    expect(advanceSmoothedAglM(100, true, 200)).toBeCloseTo(100 + 100 * AGL_ASCEND_ALPHA, 6);
    // Large upward teleport (> AGL_ASCEND_SNAP_M) snaps immediately so aerial forests appear right away.
    expect(advanceSmoothedAglM(0, true, AGL_ASCEND_SNAP_M + 50)).toBe(AGL_ASCEND_SNAP_M + 50);

    // Moderate downward drop (e.g. crossing a 220 m ridge or valley floor, <= AGL_DESCEND_SNAP_M)
    // settles gently via AGL_DESCEND_ALPHA rather than collapsing draw distance in 1 frame.
    const descended = advanceSmoothedAglM(300, true, 80);
    expect(descended).toBeCloseTo(300 + (80 - 300) * AGL_DESCEND_ALPHA, 6);
    expect(descended).toBeGreaterThan(280);

    // Massive downward teleport (> AGL_DESCEND_SNAP_M) snaps cleanly.
    expect(advanceSmoothedAglM(AGL_DESCEND_SNAP_M + 100, true, 0)).toBe(0);
  });
});

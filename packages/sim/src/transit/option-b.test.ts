import type { RingPos, RingSpec } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import {
  isCairnPosOnOptionBWindow,
  resolveCairnOptionBBandPairs,
  wrapCairnAbsS,
  wrapCairnPosInto,
} from '../cairns/option-b.ts';
import {
  isEchoStonePosOnOptionBWindow,
  resolveEchoStoneOptionBBandPairs,
  wrapEchoStoneAbsS,
  wrapEchoStonePosInto,
} from '../echo-stones/option-b.ts';
import {
  isEcologyPosInOptionBWindow,
  isEcologyRingSterile,
  resolveEcologyOptionBBandPairs,
} from '../ecology/option-b.ts';
import {
  isFaunaPosInOptionBWindow,
  isFaunaRingSterile,
  resolveFaunaOptionBBandPairs,
} from '../fauna/option-b.ts';
import {
  isGearPosOnOptionBWindow,
  normaliseGearPosSafe,
  resolveGearOptionBBandPairs,
  wrapGearAbsS,
} from '../gear/option-b.ts';
import {
  isMarkingPosOnOptionBWindow,
  resolveMarkingOptionBBandPairs,
  wrapMarkingAbsS,
  wrapMarkingPosInto,
} from '../markings/option-b.ts';
import {
  isSoaringPosOnOptionBWindow,
  resolveSoaringOptionBBandPairs,
  wrapSoaringAbsS,
  wrapSoaringPosInto,
} from '../soaring/option-b.ts';
import {
  isSurveyPosOnOptionBWindow,
  resolveSurveyOptionBBandPairs,
  wrapSurveyAbsS,
  wrapSurveyPosInto,
} from '../survey/option-b.ts';
import {
  isSurvivalPosOnOptionBWindow,
  resolveSurvivalOptionBBandPairs,
  wrapSurvivalAbsS,
} from '../survival/exposure.ts';
import {
  isTerminatorPosInOptionBWindow,
  isTerminatorRingVacuumOrWrecked,
  resolveTerminatorOptionBBandPairs,
} from '../weather-terminator/option-b.ts';
import {
  isTransitPosOnOptionBWindow,
  resolveTransitOptionBBandPairs,
  snapTransitStopToLandStripInto,
} from './option-b.ts';

describe('sim Option B leaf helpers — unified generator normalization, overflow wrap & array guards', () => {
  // Non-tile-quantised circumference (`20_500 / 64 = 320.3125`) exercises modular TILE_BASE_M reduction.
  const C = 20_500;
  const mixedSpec: Pick<RingSpec, 'circumferenceM' | 'ends' | 'bands' | 'generator'> = {
    circumferenceM: C,
    ends: 'caps',
    bands: undefined,
    generator: ' ONEILL-BANDED-V1 ',
  };

  const pairResolvers = [
    resolveTransitOptionBBandPairs,
    resolveSurvivalOptionBBandPairs,
    resolveEcologyOptionBBandPairs,
    resolveFaunaOptionBBandPairs,
    resolveTerminatorOptionBBandPairs,
    resolveCairnOptionBBandPairs,
    resolveEchoStoneOptionBBandPairs,
    resolveGearOptionBBandPairs,
    resolveMarkingOptionBBandPairs,
    resolveSoaringOptionBBandPairs,
    resolveSurveyOptionBBandPairs,
  ];

  const windowPredicates = [
    isTransitPosOnOptionBWindow,
    isSurvivalPosOnOptionBWindow,
    isEcologyPosInOptionBWindow,
    isFaunaPosInOptionBWindow,
    isTerminatorPosInOptionBWindow,
    isCairnPosOnOptionBWindow,
    isEchoStonePosOnOptionBWindow,
    isGearPosOnOptionBWindow,
    isMarkingPosOnOptionBWindow,
    isSoaringPosOnOptionBWindow,
    isSurveyPosOnOptionBWindow,
  ];

  it('normalizes trimmed mixed-case oneill-banded-v1, caps huge bands at 12, and keeps Option A at 0', () => {
    for (const resolve of pairResolvers) {
      expect(resolve(mixedSpec)).toBe(3);
      expect(resolve({ ...mixedSpec, bands: Number.NaN })).toBe(3);
      expect(resolve({ ...mixedSpec, bands: 1 })).toBe(0);
      expect(resolve({ ...mixedSpec, bands: 1e9 })).toBe(12);
    }
  });

  it('wraps extreme ts0=1e308 and s=1e308 on non-quantised cylinders without NaN and rejects arrays', () => {
    const baseHuge = wrapSurvivalAbsS({ ts0: 1e308, s: 0, u: 0, h: 0 }, C);
    expect(Number.isFinite(baseHuge)).toBe(true);
    const glassAbsS = C * (0.72 / 3);
    const offsetS = (((glassAbsS - baseHuge) % C) + C) % C;
    const hugeGlassPos: RingPos = { ts0: 1e308, s: offsetS, u: 0, h: 0 };

    for (const isWindow of windowPredicates) {
      expect(isWindow(mixedSpec, hugeGlassPos)).toBe(true);
      expect(isWindow(mixedSpec, [] as never)).toBe(false);
    }
    expect(isTransitPosOnOptionBWindow(mixedSpec, hugeGlassPos, Number.NaN)).toBe(true);

    // Extreme s = 1e308 stays finite across all wrap*AbsS helpers.
    const hugeS: RingPos = { ts0: 5, s: 1e308, u: 1, h: 2 };
    for (const wrap of [
      wrapSurvivalAbsS,
      wrapCairnAbsS,
      wrapEchoStoneAbsS,
      wrapGearAbsS,
      wrapMarkingAbsS,
      wrapSoaringAbsS,
      wrapSurveyAbsS,
    ]) {
      const w = wrap(hugeS, C);
      expect(Number.isFinite(w)).toBe(true);
      expect(w).toBeGreaterThanOrEqual(0);
      expect(w).toBeLessThan(C);
      expect(wrap([] as never, C)).toBe(0);
    }

    // Nullish/array target and out guards never throw.
    expect(isEcologyRingSterile([] as never)).toBe(false);
    expect(isFaunaRingSterile([] as never)).toBe(false);
    expect(isTerminatorRingVacuumOrWrecked([] as never)).toBe(false);
    expect(snapTransitStopToLandStripInto(mixedSpec, [] as never, null as never)).toBe(false);
    expect(wrapCairnPosInto([] as never, C, null as never).ts0).toBe(0);
    expect(wrapEchoStonePosInto([] as never, C, null as never).ts0).toBe(0);
    expect(wrapMarkingPosInto([] as never, C, null as never).ts0).toBe(0);
    expect(wrapSoaringPosInto([] as never, C, null as never).ts0).toBe(0);
    expect(wrapSurveyPosInto([] as never, C, null as never).ts0).toBe(0);
    expect(normaliseGearPosSafe([] as never, C).ts0).toBe(0);
  });
});

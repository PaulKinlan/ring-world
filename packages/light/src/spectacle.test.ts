import type { RingSpec } from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SPECTACLE_LEAD_S,
  dayFractionAt,
  dayLengthS,
  lightAt,
  nextSpectacle,
  ringSpectacles,
  spectacleDayFraction,
} from './index.ts';

function presetSpec(id: string): RingSpec {
  const overrides = presets[id];
  if (!overrides) throw new Error(`missing preset "${id}"`);
  return ringSpecFromName('amber-hollow', overrides).spec;
}

function artificialSpec(kind: 'axis-line' | 'track-sun', condition = 1): RingSpec {
  const { spec } = ringSpecFromName('amber-hollow', { ringClass: 'small', light: 'artificial' });
  if (spec.light.kind !== 'artificial') throw new Error('expected artificial light');
  return {
    ...spec,
    light: { kind: 'artificial', artificial: { ...spec.light.artificial, kind, condition } },
  };
}

const SQUARES = presetSpec('great');
const ORBITAL = presetSpec('orbital');
const AXIS_LINE = artificialSpec('axis-line', 1);
const TRACK_SUN = artificialSpec('track-sun', 1);

describe('nextSpectacle almanac (#176)', () => {
  it.each([
    ['squares', SQUARES, 'Eclipse'],
    ['orbital', ORBITAL, 'Archlight'],
    ['artificial axis-line', AXIS_LINE, 'Nightfall'],
    ['artificial track-sun', TRACK_SUN, 'Nightfall'],
  ] as const)(
    'lands exactly leadS seconds before dawn, dusk, and %s onset',
    (_name, spec, thirdLabel) => {
      const absS = spec.circumferenceM * 0.31;
      const leadS = DEFAULT_SPECTACLE_LEAD_S;
      const list = ringSpectacles(spec, leadS);
      expect(list.map((s) => [s.kind, s.label])).toEqual([
        ['dawn', 'Dawn'],
        ['dusk', 'Dusk'],
        ['eclipse', thirdLabel],
      ]);

      const dawn = nextSpectacle(spec, absS, 1000, 'dawn', leadS);
      expect(dawn.waitS).toBeGreaterThan(0);
      expect(dawn.waitS).toBeLessThanOrEqual(dayLengthS(spec));
      expect(lightAt(spec, absS, 0, dawn.timeS).sunVisible).toBe(0);
      expect(
        lightAt(spec, absS, 0, dawn.timeS + leadS + dawn.durationS * 0.1).sunVisible,
      ).toBeGreaterThan(0);

      const dusk = nextSpectacle(spec, absS, 1000, 'dusk', leadS);
      expect(lightAt(spec, absS, 0, dusk.timeS).sunVisible).toBe(1);
      expect(
        lightAt(spec, absS, 0, dusk.timeS + leadS + dusk.durationS * 0.1).sunVisible,
      ).toBeLessThan(1);

      const eclipse = nextSpectacle(spec, absS, 1000, 'eclipse', leadS);
      expect(lightAt(spec, absS, 0, eclipse.timeS).sunVisible).toBeGreaterThan(0);
      expect(lightAt(spec, absS, 0, eclipse.timeS + leadS + 2).sunVisible).toBe(0);
    },
  );

  it('picks the chronologically earliest spectacle when kind is omitted and advances a full day at boundary', () => {
    const absS = SQUARES.circumferenceM - 12.5; // right before s = 0 seam
    const all = ringSpectacles(SQUARES);
    const soonest = nextSpectacle(SQUARES, absS, 500);
    const explicit = all.map((s) => nextSpectacle(SQUARES, absS, 500, s.kind));
    const minWait = Math.min(...explicit.map((e) => e.waitS));
    expect(soonest.waitS).toBeCloseTo(minWait, 9);
    expect(dayFractionAt(SQUARES, absS, soonest.timeS)).toBeCloseTo(soonest.dayFraction, 9);

    // Asking again right on top of the scheduled event advances one full local day.
    const nextCycle = nextSpectacle(SQUARES, absS, soonest.timeS, soonest.kind);
    expect(nextCycle.waitS).toBeCloseTo(dayLengthS(SQUARES), 6);
  });

  it('handles degenerate orbital tilt, tiny shadow plates, and non-finite leadS safely', () => {
    const polar: RingSpec = {
      ...ORBITAL,
      light: { kind: 'orbital', orbit: { dayLengthS: 86_400, tiltRad: Math.PI / 2, phase: 0 } },
    };
    const tinyPlate: RingSpec = {
      ...SQUARES,
      light: {
        kind: 'squares',
        plates: {
          count: 20,
          plateRadiusM: 4.5e10,
          angularLength: 1e-5,
          periodS: 20 * 86_400,
          phase: 0,
        },
      },
    };
    for (const spec of [polar, tinyPlate]) {
      for (const kind of ['dawn', 'dusk', 'eclipse'] as const) {
        const f = spectacleDayFraction(spec, kind, Number.NaN);
        expect(Number.isFinite(f)).toBe(true);
        expect(f).toBeGreaterThanOrEqual(0);
        expect(f).toBeLessThan(1);
      }
    }

    // Non-finite absS/timeS and degenerate zero-plate or infinite-day specs stay finite in [0, 1).
    const nanPos = nextSpectacle(SQUARES, Number.NaN, Number.NaN, 'dawn');
    expect(Number.isFinite(nanPos.timeS)).toBe(true);
    expect(Number.isFinite(nanPos.waitS)).toBe(true);
    expect(nanPos.dayFraction).toBeGreaterThanOrEqual(0);
    expect(nanPos.dayFraction).toBeLessThan(1);

    const seamWrap = nextSpectacle(ORBITAL, -1e-17, 0, 'dusk');
    expect(Number.isFinite(seamWrap.waitS)).toBe(true);
    expect(seamWrap.dayFraction).toBeGreaterThanOrEqual(0);
    expect(seamWrap.dayFraction).toBeLessThan(1);

    const zeroPlates: RingSpec = {
      ...SQUARES,
      light: {
        kind: 'squares',
        plates: { count: 0, plateRadiusM: 1e10, angularLength: 0.1, periodS: 0, phase: 0 },
      },
    };
    const degen = nextSpectacle(zeroPlates, 0, 100);
    expect(Number.isFinite(degen.waitS)).toBe(true);
    expect(Number.isFinite(degen.timeS)).toBe(true);
    expect(degen.dayFraction).toBeGreaterThanOrEqual(0);
    expect(degen.dayFraction).toBeLessThan(1);

    const infDay: RingSpec = {
      ...ORBITAL,
      light: {
        kind: 'orbital',
        orbit: { dayLengthS: Number.POSITIVE_INFINITY, tiltRad: Number.NaN, phase: 0 },
      },
    };
    const infEv = nextSpectacle(infDay, 0, 100);
    expect(Number.isFinite(infEv.waitS)).toBe(true);
    expect(Number.isFinite(infEv.timeS)).toBe(true);

    // Subnormal plates.count (slotAngle = Infinity), nullish spec/star, and unknown light.kind stay finite (#2108).
    if (SQUARES.light.kind !== 'squares') throw new Error('expected squares');
    const subnormalPlates: RingSpec = {
      ...SQUARES,
      light: {
        kind: 'squares',
        plates: {
          ...SQUARES.light.plates,
          count: 1e-308,
        },
      },
    };
    for (const kind of ['dawn', 'dusk', 'eclipse'] as const) {
      const f = spectacleDayFraction(subnormalPlates, kind);
      expect(Number.isFinite(f)).toBe(true);
      expect(f).toBeGreaterThanOrEqual(0);
      expect(f).toBeLessThan(1);
    }
    const subEv = nextSpectacle(subnormalPlates, 0, 100);
    expect(Number.isFinite(subEv.timeS)).toBe(true);
    expect(Number.isFinite(subEv.waitS)).toBe(true);

    const nullSpec = null as unknown as RingSpec;
    const unknownSpec = {
      ...SQUARES,
      star: undefined as unknown as RingSpec['star'],
      light: { kind: 'custom' } as unknown as RingSpec['light'],
    };
    for (const badSpec of [nullSpec, unknownSpec]) {
      const specs = ringSpectacles(badSpec);
      expect(specs).toHaveLength(3);
      expect(specs[2]?.label).toBe('Nightfall');
      const ev = nextSpectacle(badSpec, 0, 100);
      expect(Number.isFinite(ev.timeS)).toBe(true);
      expect(Number.isFinite(ev.waitS)).toBe(true);
      expect(ev.dayFraction).toBeGreaterThanOrEqual(0);
      expect(ev.dayFraction).toBeLessThan(1);
    }

    // Overflowing timeS = Number.MAX_VALUE, invalid runtime kind, and array sub-blocks stay finite & valid.
    const maxTimeEv = nextSpectacle(SQUARES, 0, Number.MAX_VALUE, 'dawn');
    expect(Number.isFinite(maxTimeEv.timeS)).toBe(true);
    expect(Number.isFinite(maxTimeEv.waitS)).toBe(true);
    const badKindEv = nextSpectacle(SQUARES, 0, 500, 'bogus' as unknown as 'dawn');
    expect(['dawn', 'dusk', 'eclipse']).toContain(badKindEv.kind);
    const arraySubSpec = {
      ...SQUARES,
      light: { kind: 'squares', plates: [] as never },
    } as RingSpec;
    expect(nextSpectacle(arraySubSpec, 0, 100).waitS).toBe(0);
  });

  it('invalidates cached spectacle invariants when RingSpec light fields are mutated in-place (#6099)', () => {
    const mutable = structuredClone(SQUARES);
    const before = ringSpectacles(mutable);
    if (mutable.light.kind !== 'squares') throw new Error('expected squares');
    mutable.light.plates.count = 6;
    mutable.light.plates.periodS = 120_000;
    const after = ringSpectacles(mutable);
    expect(after[0]?.dayFraction).not.toBe(before[0]?.dayFraction);
    expect(after[0]?.durationS).not.toBe(before[0]?.durationS);
  });
});

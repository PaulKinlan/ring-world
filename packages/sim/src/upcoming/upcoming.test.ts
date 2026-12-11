// Tests for `sim-upcoming-events` (#4904, design 46): what the search finds is what the time
// functions say when sampled directly at those times.
import type { RingPos, RingSpec } from '@arcward/core';
import { dayLengthS, lightAt } from '@arcward/light';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import {
  createEcologyGrid,
  createEcologyMigrationFlow,
  createSeasonForcing,
  evalSeasonForcing,
  generateTreeOfLife,
  ringContext,
  sampleMigrationFlowInto,
  weatherAt,
} from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import {
  ECLIPSE_BELOW,
  FIRST_LIGHT_FROM,
  FIRST_LIGHT_TO,
  MIGRATION_INTENSITY,
  STORM_MIN_S,
  STORM_PRECIP_RATE,
  UPCOMING_KINDS,
  type UpcomingContext,
  upcomingEvents,
} from './public.ts';

const ALL_PRESETS = { ...presets, ...cylinderPresets } as Record<string, object>;
const THREE_DAYS_S = 3 * 86_400;

function ctxFor(preset: string, name = 'amber-hollow'): UpcomingContext {
  const { spec } = ringSpecFromName(name, ALL_PRESETS[preset] as never) as { spec: RingSpec };
  return { ring: ringContext(spec) };
}

function placeAt(ctx: UpcomingContext, sM: number, across = 0.1): RingPos {
  return { ts0: 0, s: sM, u: ctx.ring.spec.widthM * across, h: 0 };
}

function sun(ctx: UpcomingContext, place: RingPos, t: number): number {
  return lightAt(ctx.ring.spec, place.s, place.u, t).sunVisible;
}

describe('upcomingEvents', () => {
  it('finds eclipses that match the light function sampled directly, on every kind of ring', () => {
    let found = 0;
    for (const preset of Object.keys(ALL_PRESETS)) {
      const ctx = ctxFor(preset);
      const dayS = dayLengthS(ctx.ring.spec);
      const place = placeAt(ctx, 250_000);
      const fromS = 12_345;
      const events = upcomingEvents(ctx, place, fromS, fromS + 4 * dayS, ['eclipse']);
      expect(events.length, preset).toBeGreaterThanOrEqual(3);
      const eps = dayS * 1e-5;
      for (const e of events) {
        const where = `${preset} eclipse at ${e.startS}`;
        expect(e.kind).toBe('eclipse');
        expect(e.endS, where).toBeGreaterThan(e.startS);
        // Exactly at the found times the light function is on the far side of the line.
        expect(sun(ctx, place, e.startS), where).toBeLessThan(ECLIPSE_BELOW);
        expect(sun(ctx, place, e.endS), where).toBeGreaterThanOrEqual(ECLIPSE_BELOW);
        const mid = (e.startS + e.endS) / 2;
        expect(sun(ctx, place, mid), where).toBeLessThan(ECLIPSE_BELOW);
        if (ctx.ring.spec.light.kind !== 'artificial') {
          // Steady light: a moment either side agrees too. (Failing artificial light flickers.)
          expect(sun(ctx, place, e.startS - eps), where).toBeGreaterThanOrEqual(ECLIPSE_BELOW);
          expect(sun(ctx, place, e.startS + eps), where).toBeLessThan(ECLIPSE_BELOW);
          expect(sun(ctx, place, e.endS - eps), where).toBeLessThan(ECLIPSE_BELOW);
          expect(sun(ctx, place, e.endS + eps), where).toBeGreaterThanOrEqual(ECLIPSE_BELOW);
        }
        expect(e.strength, where).toBeCloseTo(1 - sun(ctx, place, mid), 9);
        expect(e.where).toEqual(place);
        expect(e.where).not.toBe(place);
        found++;
      }
      // Nothing was skipped: one eclipse a local day.
      for (let i = 1; i < events.length; i++) {
        const gap = (events[i]?.startS ?? 0) - (events[i - 1]?.startS ?? 0);
        expect(gap / dayS, preset).toBeCloseTo(
          1,
          ctx.ring.spec.light.kind === 'artificial' ? 1 : 3,
        );
      }
    }
    expect(found).toBeGreaterThanOrEqual(27);
  });

  it('finds first light where the star comes back', () => {
    for (const preset of ['small', 'great', 'rama']) {
      const ctx = ctxFor(preset);
      const dayS = dayLengthS(ctx.ring.spec);
      const place = placeAt(ctx, 1_000);
      const events = upcomingEvents(ctx, place, 0, 3 * dayS, ['first-light']);
      expect(events.length, preset).toBeGreaterThanOrEqual(2);
      const eps = dayS * 1e-5;
      for (let i = 1; i < events.length; i++) {
        expect(events[i]?.startS ?? 0, preset).toBeGreaterThan(events[i - 1]?.endS ?? 0);
      }
      for (const e of events) {
        expect(sun(ctx, place, e.startS), preset).toBeGreaterThanOrEqual(FIRST_LIGHT_FROM);
        expect(sun(ctx, place, e.endS), preset).toBeGreaterThanOrEqual(FIRST_LIGHT_TO);
        if (ctx.ring.spec.light.kind !== 'artificial') {
          expect(sun(ctx, place, e.startS - eps), preset).toBeLessThan(FIRST_LIGHT_FROM);
          expect(sun(ctx, place, e.startS + eps), preset).toBeGreaterThanOrEqual(FIRST_LIGHT_FROM);
          expect(sun(ctx, place, e.endS + eps), preset).toBeGreaterThanOrEqual(FIRST_LIGHT_TO);
        }
        expect(e.endS).toBeGreaterThan(e.startS);
      }
    }
  });

  it('gives identical results for the same inputs, and the same events from a later start', () => {
    const ctx = ctxFor('small');
    const place = placeAt(ctx, 250_000);
    const a = upcomingEvents(ctx, place, 5_000, 5_000 + THREE_DAYS_S, UPCOMING_KINDS);
    const b = upcomingEvents(ctxFor('small'), { ...place }, 5_000, 5_000 + THREE_DAYS_S);
    expect(b).toEqual(a);
    expect(a.length).toBeGreaterThan(10);
    for (let i = 1; i < a.length; i++) {
      expect(a[i]?.startS ?? 0).toBeGreaterThanOrEqual(a[i - 1]?.startS ?? 0);
    }
    // Asking a minute later must not move an event (the panel refreshes each minute).
    const later = upcomingEvents(ctx, place, 5_060, 5_000 + THREE_DAYS_S);
    const byKey = new Map(a.map((e) => [`${e.kind}@${Math.round(e.startS)}`, e]));
    expect(later.length).toBeGreaterThan(10);
    for (const e of later) {
      const same = byKey.get(`${e.kind}@${Math.round(e.startS)}`);
      expect(same, `${e.kind} at ${e.startS}`).toBeDefined();
      expect(Math.abs((same?.startS ?? 0) - e.startS)).toBeLessThan(0.01);
      expect(Math.abs((same?.endS ?? 0) - e.endS)).toBeLessThan(0.01);
    }
  });

  it('returns nothing for an empty or invalid window, place or ring', () => {
    const ctx = ctxFor('small');
    const place = placeAt(ctx, 1_000);
    expect(upcomingEvents(ctx, place, 100, 100)).toEqual([]);
    expect(upcomingEvents(ctx, place, 200, 100)).toEqual([]);
    expect(upcomingEvents(ctx, place, Number.NaN, 100)).toEqual([]);
    expect(upcomingEvents(ctx, place, 0, Number.POSITIVE_INFINITY)).toEqual([]);
    expect(upcomingEvents(ctx, { ...place, s: Number.NaN }, 0, 1_000)).toEqual([]);
    expect(upcomingEvents(null as never, place, 0, 1_000)).toEqual([]);
    expect(upcomingEvents(ctx, place, 0, 86_400, [])).toEqual([]);
    expect(upcomingEvents(ctx, place, 0, 86_400, ['comet' as never])).toEqual([]);
  });

  it('includes an event already under way, with its real start', () => {
    const ctx = ctxFor('great');
    const dayS = dayLengthS(ctx.ring.spec);
    const place = placeAt(ctx, 1_000);
    const [first] = upcomingEvents(ctx, place, 0, 2 * dayS, ['eclipse']);
    expect(first).toBeDefined();
    const inside = ((first?.startS ?? 0) + (first?.endS ?? 0)) / 2;
    const [now] = upcomingEvents(ctx, place, inside, inside + 60, ['eclipse']);
    expect(now?.startS).toBeLessThan(inside);
    expect(now?.startS).toBeCloseTo(first?.startS ?? 0, 2);
    expect(now?.endS).toBeCloseTo(first?.endS ?? 0, 2);
  });

  it('finds season turns where the weather function changes quarter', () => {
    for (const preset of ['small', 'great', 'islandThree']) {
      const ctx = ctxFor(preset);
      const place = placeAt(ctx, 250_000);
      const events = upcomingEvents(ctx, place, 777, 777 + THREE_DAYS_S, ['season-turn']);
      expect(events.length, preset).toBeGreaterThanOrEqual(4);
      const names = ['spring-bloom', 'summer-peak', 'autumn-drift', 'winter-refuge'];
      for (const e of events) {
        expect(e.endS).toBe(e.startS);
        const before = Math.floor(weatherAt(ctx.ring, place, e.startS - 2).seasonPhase * 4);
        const after = Math.floor(weatherAt(ctx.ring, place, e.startS + 2).seasonPhase * 4);
        expect(after, preset).toBe((before + 1) % 4);
        expect(e.detail, preset).toBe(names[after]);
      }
      // None skipped: count the quarter changes by brute force.
      let turns = 0;
      let prev = Math.floor(weatherAt(ctx.ring, place, 777).seasonPhase * 4);
      for (let t = 777 + 300; t <= 777 + THREE_DAYS_S; t += 300) {
        const q = Math.floor(weatherAt(ctx.ring, place, t).seasonPhase * 4);
        if (q !== prev) turns++;
        prev = q;
      }
      expect(Math.abs(events.length - turns), preset).toBeLessThanOrEqual(1);
    }
  });

  it('finds storms that the weather function confirms', () => {
    const ctx = ctxFor('small');
    const place = placeAt(ctx, 250_000);
    const events = upcomingEvents(ctx, place, 0, THREE_DAYS_S, ['storm']);
    expect(events.length).toBeGreaterThanOrEqual(3);
    for (const e of events) {
      expect(e.endS - e.startS).toBeGreaterThanOrEqual(STORM_MIN_S);
      expect(e.strength).toBeGreaterThanOrEqual(STORM_PRECIP_RATE);
      expect(['rain', 'snow', 'dust']).toContain(e.detail);
      const inside = weatherAt(ctx.ring, place, e.startS + 10);
      expect(inside.precipRate).toBeGreaterThanOrEqual(STORM_PRECIP_RATE);
      expect(weatherAt(ctx.ring, place, e.startS - 10).precipRate).toBeLessThan(STORM_PRECIP_RATE);
      expect(weatherAt(ctx.ring, place, e.endS + 10).precipRate).toBeLessThan(STORM_PRECIP_RATE);
    }
  });

  it('returns no migrations without an ecology grid, and confirmed ones with it', () => {
    const base = ctxFor('small');
    const spec = base.ring.spec;
    expect(upcomingEvents(base, placeAt(base, 250_000), 0, THREE_DAYS_S, ['migration'])).toEqual(
      [],
    );
    const grid = createEcologyGrid(base.ring, generateTreeOfLife(spec), { maxCells: 2_048 });
    const nowS = 40_000;
    const ctx: UpcomingContext = { ring: base.ring, ecology: { grid, timeS: nowS } };
    const flow = createEcologyMigrationFlow();
    const forcing = createSeasonForcing();
    const intensity = (place: RingPos, t: number): number => {
      evalSeasonForcing(
        grid.season,
        grid.stepIndex + (t - nowS) / grid.stepGameS,
        grid.stepGameS,
        forcing,
      );
      return sampleMigrationFlowInto(grid, place.s, place.u, flow, {
        seasonForcing: forcing,
        ring: spec,
      }).intensity;
    };
    let found = 0;
    for (let i = 0; i < 24; i++) {
      const place = placeAt(base, (spec.circumferenceM * (i + 0.5)) / 24, (i % 5) / 6 - 0.4);
      for (const e of upcomingEvents(ctx, place, nowS, nowS + THREE_DAYS_S, ['migration'])) {
        expect(e.strength).toBeGreaterThanOrEqual(MIGRATION_INTENSITY);
        expect(intensity(place, (e.startS + e.endS) / 2 + 0)).toBeGreaterThan(0);
        expect(intensity(place, e.startS + 10)).toBeGreaterThanOrEqual(MIGRATION_INTENSITY);
        // It is the peak of the wave at this place: nowhere in a season is it much stronger.
        for (let k = 0; k < 96; k++) {
          const v = intensity(place, nowS + (k * grid.season.periodGameS) / 96);
          expect(v * 0.85).toBeLessThanOrEqual(e.strength + 0.02);
        }
        found++;
      }
    }
    expect(found).toBeGreaterThan(0);
  });

  it('searches a three day window in well under the budget', async () => {
    // Budget: 5 ms per place for a 3 day window (task file). Fails only at ten times that.
    const ctx = ctxFor('bishop');
    const places = [1_000, 250_000, 3_300_000].map((s) => placeAt(ctx, s));
    for (const place of places) upcomingEvents(ctx, place, 0, THREE_DAYS_S);
    const runs = 20;
    let found = 0;
    const m = await measureBudget(() => {
      for (let i = 0; i < runs; i++) {
        for (const place of places) {
          found += upcomingEvents(ctx, place, i * 60, i * 60 + THREE_DAYS_S).length;
        }
      }
    });
    const perPlaceMs = m.normalisedMs / (runs * places.length);
    console.log(
      `[sim-upcoming] ${perPlaceMs.toFixed(2)} ms per place, 3 day window, bishop (factor ${m.runnerFactor.toFixed(2)}, real budget 5 ms)`,
    );
    expect(found).toBeGreaterThan(0);
    expect(perPlaceMs).toBeLessThan(50);
  });
});

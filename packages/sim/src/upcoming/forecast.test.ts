// Tests for the sim-side migration forecast (#5053): the page's `forecastMigrations` request is
// answered with exactly what `upcomingEvents(..., ['migration'])` finds against the live grid.
import {
  MAX_FORECAST_PASSINGS_PER_PLACE,
  MAX_FORECAST_PLACES,
  type MigrationForecastRequest,
  type RingPos,
  type RingSpec,
} from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { createEcologyGrid, generateTreeOfLife, ringContext } from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import { ringNowS } from '../clock/clock.ts';
import { createWorld, setRing } from '../core/world.ts';
import { getEcologyGrid, setEcologySimOptions, stepEcologySim } from '../ecology/state.ts';
import { ECOLOGY_SIM_FLAG } from '../ecology/types.ts';
import {
  FORECAST_DEFAULT_PER_PLACE,
  forecastMigrations,
  migrationForecastContext,
  type UpcomingContext,
  upcomingEvents,
} from './public.ts';

const ALL_PRESETS = { ...presets, ...cylinderPresets } as Record<string, object>;
const THREE_DAYS_S = 3 * 86_400;
const NOW_S = 40_000;

function gridCtx(): UpcomingContext {
  const { spec } = ringSpecFromName('amber-hollow', ALL_PRESETS.small as never) as {
    spec: RingSpec;
  };
  const ring = ringContext(spec);
  const grid = createEcologyGrid(ring, generateTreeOfLife(spec), { maxCells: 2_048 });
  return { ring, ecology: { grid, timeS: NOW_S } };
}

function placesAround(ctx: UpcomingContext, n: number): { id: string; pos: RingPos }[] {
  const spec = ctx.ring.spec;
  return Array.from({ length: n }, (_, i) => ({
    id: `p${i}`,
    pos: {
      ts0: 0,
      s: (spec.circumferenceM * (i + 0.5)) / n,
      u: spec.widthM * ((i % 5) / 6 - 0.4),
      h: 0,
    },
  }));
}

describe('forecastMigrations', () => {
  const ctx = gridCtx();

  it('says unavailable, with the same id, when there is no ecology grid', () => {
    const req: MigrationForecastRequest = {
      id: 7,
      places: placesAround(ctx, 2),
      fromS: 0,
      toS: THREE_DAYS_S,
    };
    expect(forecastMigrations(null, req)).toEqual({ id: 7, available: false, places: [] });
    expect(forecastMigrations({ ring: ctx.ring }, req)).toEqual({
      id: 7,
      available: false,
      places: [],
    });
  });

  it('answers each place with what upcomingEvents finds there', () => {
    const places = placesAround(ctx, MAX_FORECAST_PLACES);
    const res = forecastMigrations(ctx, {
      id: 3,
      places,
      fromS: NOW_S,
      toS: NOW_S + THREE_DAYS_S,
      maxPerPlace: 4,
    });
    expect(res.id).toBe(3);
    expect(res.available).toBe(true);
    expect(res.places.map((p) => p.id)).toEqual(places.map((p) => p.id));
    let found = 0;
    for (let i = 0; i < places.length; i++) {
      const place = places[i] as (typeof places)[number];
      const want = upcomingEvents(ctx, place.pos, NOW_S, NOW_S + THREE_DAYS_S, ['migration'], {
        maxPerKind: 4,
      }).map((e) => ({
        startS: e.startS,
        endS: e.endS,
        strength: e.strength,
        speciesId: e.detail,
      }));
      expect(res.places[i]?.passings).toEqual(want);
      for (const p of want) expect(p.speciesId.length).toBeGreaterThan(0);
      found += want.length;
    }
    expect(found).toBeGreaterThan(0);
  });

  it('clamps the place count and passings per place, and skips bad places', () => {
    const many = placesAround(ctx, MAX_FORECAST_PLACES + 4);
    const window = { fromS: NOW_S, toS: NOW_S + 12 * THREE_DAYS_S };
    const capped = forecastMigrations(ctx, { id: 1, places: many, ...window, maxPerPlace: 99 });
    expect(capped.places).toHaveLength(MAX_FORECAST_PLACES);
    for (const p of capped.places) {
      expect(p.passings.length).toBeLessThanOrEqual(MAX_FORECAST_PASSINGS_PER_PLACE);
    }
    const one = forecastMigrations(ctx, { id: 1, places: many, ...window, maxPerPlace: 0 });
    for (const p of one.places) expect(p.passings.length).toBeLessThanOrEqual(1);
    const byDefault = forecastMigrations(ctx, { id: 1, places: many, ...window });
    for (const p of byDefault.places) {
      expect(p.passings.length).toBeLessThanOrEqual(FORECAST_DEFAULT_PER_PLACE);
    }

    const [good] = many;
    const odd = forecastMigrations(ctx, {
      id: Number.NaN,
      places: [
        { id: 42, pos: good?.pos } as never,
        { id: 'nan', pos: { ts0: 0, s: Number.NaN, u: 0, h: 0 } },
        null as never,
        { id: 'nopos' } as never,
      ],
      ...window,
    });
    expect(odd).toEqual({
      id: 0,
      available: true,
      places: [
        { id: 'nan', passings: [] },
        { id: 'nopos', passings: [] },
      ],
    });
    const backwards = forecastMigrations(ctx, {
      id: 2,
      places: many.slice(0, 2),
      fromS: 100,
      toS: 50,
    });
    expect(backwards.places.every((p) => p.passings.length === 0)).toBe(true);
    expect(forecastMigrations(ctx, { id: 5, places: null as never, ...window }).places).toEqual([]);
  });
});

describe('forecastMigrations cost', () => {
  it("answers the panel's eight places over three days well inside a sim tick", async () => {
    // The worker answers on its message handler, between ticks. Budget: 8 ms for 8 places (one
    // 16.7 ms tick of headroom halved); fails only at ten times that.
    const ctx = gridCtx();
    const req = { id: 1, places: placesAround(ctx, 8), fromS: NOW_S, toS: NOW_S + THREE_DAYS_S };
    forecastMigrations(ctx, req);
    const runs = 10;
    let found = 0;
    const m = await measureBudget(() => {
      for (let i = 0; i < runs; i++) {
        const res = forecastMigrations(ctx, { ...req, fromS: req.fromS + i * 60 });
        for (const p of res.places) found += p.passings.length;
      }
    });
    const perRequestMs = m.normalisedMs / runs;
    console.log(
      `[sim-forecast] ${perRequestMs.toFixed(2)} ms per 8-place request, 3 day window (factor ${m.runnerFactor.toFixed(2)}, real budget 8 ms)`,
    );
    expect(found).toBeGreaterThan(0);
    expect(perRequestMs).toBeLessThan(80);
  });
});

describe('migrationForecastContext', () => {
  it('is null while ecology is off and reads the live grid when it is on', () => {
    const ring = ringSpecFromName('amber-arc').spec;
    const pos = { ts0: 0, s: 12, u: 0, h: 10 };
    const off = createWorld();
    setRing(off, ring, pos, [0, 0]);
    stepEcologySim(off);
    expect(migrationForecastContext(off)).toBeNull();

    const world = createWorld([ECOLOGY_SIM_FLAG]);
    setRing(world, ring, pos, [0, 0]);
    expect(migrationForecastContext(world)).toBeNull();
    setEcologySimOptions(world, { maxCells: 2_048 });
    stepEcologySim(world);
    const ctx = migrationForecastContext(world);
    expect(ctx).not.toBeNull();
    expect(ctx?.ecology?.grid).toBe(getEcologyGrid(world));
    expect(ctx?.ecology?.timeS).toBeCloseTo(ringNowS(world.clock), 6);
    expect(ctx?.ring.spec).toBe(ring);
    expect(forecastMigrations(ctx, { id: 9, places: [], fromS: 0, toS: 1 })).toEqual({
      id: 9,
      available: true,
      places: [],
    });
  });
});

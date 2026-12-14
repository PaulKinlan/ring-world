// Unit tests for Living Ring Calendar model (#5990): day & place grouping, overlapping & repeating
// events, confidence/error labels, paused/accelerated/DST/midnight clock states, directions, and
// "no forecast data" vs "no event" source diagnostics.
import type { RingPos, RingSpec } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import type { UpcomingEvent } from '@arcward/sim';
import { describe, expect, it } from 'vitest';
import { buildCalendar } from './calendar.ts';
import {
  buildLines,
  explainClockState,
  formatDurationS,
  formatErrorBoundS,
  formatHorizonS,
  type GameClock,
  localDayKey,
  type WatchedPlace,
} from './model.ts';
import {
  DEFAULT_UPCOMING_PREFS,
  loadUpcomingPrefs,
  type StorageLike,
  saveUpcomingPrefs,
  UPCOMING_WATCH_PREFIX,
} from './store.ts';

const NOW_MS = Date.UTC(2026, 11, 11, 19, 30, 0); // Fri 11 Dec 2026 19:30 UTC
const CLOCK: GameClock = { nowMs: NOW_MS, nowGameS: 10_000, rate: 1 };
const SPEC: RingSpec = ringSpecFromName('amber-hollow', { ringClass: 'small' as never }).spec;

const RIDGE: WatchedPlace = {
  id: 'pin:ridge',
  name: 'Ridge overlook',
  source: 'pin',
  pos: { ts0: 2, s: 250, u: 120, h: 400 },
};
const WETLAND: WatchedPlace = {
  id: 'landmark:wetland',
  name: 'Wetland basin',
  source: 'landmark',
  pos: { ts0: 14, s: 500, u: -80, h: 12 },
};
const VIEWER: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };

function ev(
  kind: UpcomingEvent['kind'],
  startS: number,
  endS: number,
  strength = 0.8,
  detail = '',
  where: RingPos = RIDGE.pos,
): UpcomingEvent {
  return { kind, startS, endS, strength, where, detail };
}

describe('Living Ring Calendar model (#5990)', () => {
  it('groups repeating and simultaneous events by local day and watched place', () => {
    // Wetland has an active migration before Ridge enters twilight tomorrow evening.
    const tomorrowBase = CLOCK.nowGameS + 86_400;
    const cal = buildCalendar(
      [
        {
          place: RIDGE,
          events: [
            // Repeating eclipse today and tomorrow + overlapping shadow-edge dusk
            ev('eclipse', CLOCK.nowGameS + 1_200, CLOCK.nowGameS + 1_800, 0.92, 'squares'),
            ev('shadow-edge', tomorrowBase + 1_000, tomorrowBase + 1_320, 0.84, 'dusk'),
            ev('eclipse', tomorrowBase + 1_100, tomorrowBase + 1_700, 0.9, 'squares'),
            ev('season-turn', tomorrowBase + 4_000, tomorrowBase + 4_000, 1, 'summer-peak'),
          ],
        },
        {
          place: WETLAND,
          events: [
            ev(
              'migration',
              CLOCK.nowGameS + 900,
              CLOCK.nowGameS + 2_100,
              0.72,
              'l2-v0',
              WETLAND.pos,
            ),
            ev(
              'flowering',
              tomorrowBase + 2_000,
              tomorrowBase + 5_000,
              0.88,
              'full-bloom',
              WETLAND.pos,
            ),
            // Duplicate ring-wide turn at same moment from second place must collapse to 1 item.
            ev(
              'season-turn',
              tomorrowBase + 4_000,
              tomorrowBase + 4_000,
              1,
              'summer-peak',
              WETLAND.pos,
            ),
          ],
        },
      ],
      {
        spec: SPEC,
        horizonS: 3 * 86_400,
        viewerPos: VIEWER,
        kinds: [
          'eclipse',
          'first-light',
          'shadow-edge',
          'season-turn',
          'storm',
          'migration',
          'flowering',
        ],
        ecologyState: 'ready',
      },
      CLOCK,
      { locale: 'en-GB', timeZone: 'UTC' },
    );

    expect(cal.days.map((d) => d.dayKey)).toEqual(['2026-12-11', '2026-12-12']);
    expect(cal.days[0]?.dayLabel).toMatch(/^Today/);
    expect(cal.days[1]?.dayLabel).toMatch(/^Tomorrow/);
    expect(cal.totalOccurrences).toBe(6);

    // Repeating same-place eclipses have distinct stable occurrenceIds across days.
    const ridgeEclipses = cal.occurrences.filter(
      (o) => o.placeId === RIDGE.id && o.kind === 'eclipse',
    );
    expect(ridgeEclipses).toHaveLength(2);
    expect(ridgeEclipses[0]?.occurrenceId).not.toBe(ridgeEclipses[1]?.occurrenceId);

    // Overlapping events (today's migration + eclipse; tomorrow's shadow-edge + eclipse) are preserved & flagged.
    expect(cal.overlapCount).toBeGreaterThanOrEqual(4);
    const dusk = cal.occurrences.find((o) => o.kind === 'shadow-edge');
    expect(dusk?.overlapCount).toBeGreaterThanOrEqual(1);
    expect(dusk?.durationText).toBe('5 min');
    expect(dusk?.strengthText).toBe('84% front');
    expect(dusk?.directionText).not.toBeNull();

    // Estimates are explicitly labeled as Estimate; exact forecasts are Forecast.
    const migration = cal.occurrences.find((o) => o.kind === 'migration');
    expect(migration?.estimate).toBe(true);
    expect(migration?.confidenceText).toMatch(/^Estimate · /);

    // Ring-wide events deduplicate across places and NEVER carry waypoint directions.
    const seasons = cal.occurrences.filter((o) => o.kind === 'season-turn');
    expect(seasons).toHaveLength(1);
    expect(seasons[0]?.ringWide).toBe(true);
    expect(seasons[0]?.placeName).toBe('Across the ring');
    expect(seasons[0]?.directionText).toBeNull();
    expect(seasons[0]?.strength).toBeNull();
    expect(seasons[0]?.durationText).toBe('Moment');
  });

  it('distinguishes no forecast data (disabled/timeout/unavailable) from no event', () => {
    const base = {
      spec: SPEC,
      horizonS: 3 * 86_400,
      kinds: [
        'eclipse',
        'first-light',
        'shadow-edge',
        'season-turn',
        'storm',
        'flowering',
      ] as const,
    };

    const disabledCal = buildCalendar([], { ...base, ecologyState: 'disabled' }, CLOCK);
    expect(disabledCal.sources.find((s) => s.id === 'ecology')?.status).toBe('disabled');
    expect(disabledCal.sources.find((s) => s.id === 'ecology')?.reason).toContain(
      'No forecast data',
    );

    const timeoutCal = buildCalendar([], { ...base, ecologyState: 'timeout' }, CLOCK);
    expect(timeoutCal.sources.find((s) => s.id === 'ecology')?.status).toBe('timeout');
    expect(timeoutCal.sources.find((s) => s.id === 'ecology')?.reason).toContain('timed out');

    const readyZeroCal = buildCalendar([], { ...base, ecologyState: 'ready' }, CLOCK);
    expect(readyZeroCal.sources.find((s) => s.id === 'ecology')?.status).toBe('ready');
    expect(readyZeroCal.sources.find((s) => s.id === 'ecology')?.reason).toBe(
      'No migration peaks at watched places',
    );
  });

  it('explains why real-world arrival times are unavailable when paused or previewing', () => {
    expect(explainClockState(null, false).wallTimesValid).toBe(false);
    const paused = explainClockState({ ...CLOCK, rate: 0 }, false);
    expect(paused.status).toBe('paused');
    expect(paused.wallTimesValid).toBe(false);
    expect(paused.detail).toMatch(/paused/i);

    const preview = explainClockState(CLOCK, true, true);
    expect(preview.status).toBe('preview');
    expect(preview.wallTimesValid).toBe(true);
    expect(preview.headline).toMatch(/Previewing/i);

    const accel = explainClockState({ ...CLOCK, rate: 60 }, false);
    expect(accel.status).toBe('sim-rate');
    expect(accel.headline).toContain('60×');

    // Paused future occurrences group into a non-wall-clock bucket with no fake wall timestamp.
    const cal = buildCalendar(
      [
        {
          place: RIDGE,
          events: [
            ev('eclipse', CLOCK.nowGameS - 100, CLOCK.nowGameS + 300, 0.9, 'squares'),
            ev('shadow-edge', CLOCK.nowGameS + 1_200, CLOCK.nowGameS + 1_500, 0.8, 'dusk'),
          ],
        },
      ],
      { spec: SPEC, horizonS: 3 * 86_400 },
      { ...CLOCK, rate: 0 },
      { locale: 'en-GB', timeZone: 'UTC' },
    );
    expect(cal.days.map((d) => d.dayKey)).toEqual(['2026-12-11', 'paused']);
    const pausedItem = cal.occurrences.find((o) => o.dayKey === 'paused');
    expect(pausedItem?.startMs).toBeNull();
    expect(pausedItem?.when).toBe('when time runs again');
  });

  it('handles midnight rollover and spring-forward / fall-back DST calendar boundaries cleanly', () => {
    // Midnight boundary in UTC: 23:55 -> 00:05 shifts localDayKey to next day.
    const preMidnightMs = Date.UTC(2026, 11, 11, 23, 55, 0);
    const midnightClock: GameClock = { nowMs: preMidnightMs, nowGameS: 0, rate: 1 };
    const midnightCal = buildCalendar(
      [
        {
          place: RIDGE,
          events: [
            ev('eclipse', 120, 420, 0.9, 'squares'), // 23:57 UTC
            ev('first-light', 600, 720, 1, 'squares'), // 00:05 UTC next day
          ],
        },
      ],
      { spec: SPEC, horizonS: 86_400 },
      midnightClock,
      { locale: 'en-GB', timeZone: 'UTC' },
    );
    expect(midnightCal.days.map((d) => d.dayKey)).toEqual(['2026-12-11', '2026-12-12']);

    // DST fall-back day in America/New_York (2026-11-01, 25h day): 00:30 EDT and 23:30 EST share 2026-11-01!
    const nyFallMorningMs = Date.UTC(2026, 10, 1, 4, 30, 0); // 00:30 EDT Nov 1
    const nyClock: GameClock = { nowMs: nyFallMorningMs, nowGameS: 0, rate: 1 };
    const nyCal = buildCalendar(
      [
        {
          place: RIDGE,
          events: [
            ev('eclipse', 23 * 3_600, 23 * 3_600 + 300, 0.8, 'squares'), // 22:30 EST Nov 1 (24 real hrs is still Nov 1 until 05:00 UTC)
            ev('first-light', 25 * 3_600, 25 * 3_600 + 300, 1, 'squares'), // 00:30 EST Nov 2
          ],
        },
      ],
      { spec: SPEC, horizonS: 3 * 86_400 },
      nyClock,
      { locale: 'en-US', timeZone: 'America/New_York' },
    );
    expect(localDayKey(nyFallMorningMs, { timeZone: 'America/New_York' })).toBe('2026-11-01');
    expect(nyCal.days.map((d) => d.dayKey)).toEqual(['2026-11-01', '2026-11-02']);
  });

  it('filters by watched place cleanly, formats bounds, and keeps compact lines intact', () => {
    expect(formatDurationS(0)).toBe('Moment');
    expect(formatDurationS(5_400)).toBe('1 h 30 min');
    expect(formatHorizonS(3 * 86_400)).toBe('3 days');
    expect(formatErrorBoundS(5)).toBe('±5 s');
    expect(formatErrorBoundS(180)).toBe('±3 min');

    const found = [
      {
        place: RIDGE,
        events: [ev('shadow-edge', CLOCK.nowGameS + 600, CLOCK.nowGameS + 900, 0.8, 'dusk')],
      },
      {
        place: WETLAND,
        events: [
          ev(
            'flowering',
            CLOCK.nowGameS + 1_200,
            CLOCK.nowGameS + 2_400,
            0.75,
            'full-bloom',
            WETLAND.pos,
          ),
        ],
      },
    ];
    const filtered = buildCalendar(
      found,
      { spec: SPEC, horizonS: THREE_DAYS, placeFilter: RIDGE.id },
      CLOCK,
    );
    expect(filtered.occurrences.map((o) => o.placeId)).toEqual([RIDGE.id]);

    const compact = buildLines(found, 'squares', CLOCK, { locale: 'en-GB', timeZone: 'UTC' });
    expect(compact.map((l) => l.text)).toEqual([
      'Shadow edge (dusk) at Ridge overlook',
      'Flowering peak at Wetland basin',
    ]);
    expect(compact[0]?.occurrenceId).toBeDefined();
  });

  it('stores optional view prefs lazily without disturbing watched-places keys', () => {
    const data = new Map<string, string>();
    const storage: StorageLike = {
      getItem: (k) => data.get(k) ?? null,
      setItem: (k, v) => void data.set(k, v),
    };
    expect(loadUpcomingPrefs(storage)).toEqual(DEFAULT_UPCOMING_PREFS);
    expect(data.size).toBe(0);
    expect(
      saveUpcomingPrefs({ view: 'compact', calendarEnabled: false, placeFilter: 'all' }, storage),
    ).toBe(true);
    expect(loadUpcomingPrefs(storage)).toEqual({
      view: 'compact',
      calendarEnabled: false,
      placeFilter: 'all',
    });
    expect([...data.keys()][0]?.startsWith(UPCOMING_WATCH_PREFIX)).toBe(true);
  });
});

const THREE_DAYS = 3 * 86_400;

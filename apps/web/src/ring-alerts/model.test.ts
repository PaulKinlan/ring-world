// Which notifications are asked for (task web-ring-alerts, #4907): quiet hours move or drop
// an alert, the limits hold, only generated names are sent, and stale alerts are cancelled.
import { describe, expect, it } from 'vitest';
import type { UpcomingLine } from '../upcoming/model.ts';
import {
  ALERT_LEAD_MS,
  type AlertSettings,
  DEFAULT_QUIET,
  localMinutes,
  MAX_ALERTS_PER_DAY,
  MAX_PENDING_ALERTS,
  placeFor,
  planAlerts,
  quietMinutesLeft,
  reconcile,
  templateFor,
} from './model.ts';

// Friday 11 December 2026, 12:00 UTC.
const NOON = Date.UTC(2026, 11, 11, 12, 0, 0);
const MIN = 60_000;
const HOUR = 60 * MIN;
const UTC = { timeZone: 'UTC' };
const RING = { name: 'amber-hollow', lightKind: 'squares' as const };
const ALL: AlertSettings = {
  kinds: ['eclipse', 'first-light', 'season-turn', 'storm', 'migration'],
  quiet: DEFAULT_QUIET,
};

export function line(over: Partial<UpcomingLine> = {}): UpcomingLine {
  const kind = over.kind ?? 'eclipse';
  const placeId = over.placeId ?? 'spot:a';
  return {
    key: `${placeId}|${kind}`,
    placeId,
    placeName: 'Spot 1',
    kind,
    detail: '',
    source: 'spot',
    text: 'Eclipse over Spot 1',
    when: 'in 1 h',
    inProgress: false,
    startMs: NOON + HOUR,
    pos: { ts0: 0, s: 0, u: 0, h: 0 },
    ringWide: kind === 'season-turn',
    ...over,
  };
}

describe('templates and places', () => {
  it('names the sentence the server holds for each kind of event', () => {
    expect(templateFor(line(), 'squares')).toBe('eclipse');
    expect(templateFor(line(), 'orbital')).toBe('night');
    expect(templateFor(line(), 'artificial')).toBe('night');
    expect(templateFor(line({ kind: 'first-light' }), 'squares')).toBe('first-light');
    expect(templateFor(line({ kind: 'storm', detail: 'snow' }), 'squares')).toBe('storm-snow');
    expect(templateFor(line({ kind: 'storm', detail: 'hail' }), 'squares')).toBeNull();
    expect(templateFor(line({ kind: 'season-turn', detail: 'spring-bloom' }), 'squares')).toBe(
      'season-spring-bloom',
    );
    expect(templateFor(line({ kind: 'season-turn', detail: '?' }), 'squares')).toBe('season-turn');
    expect(templateFor(line({ kind: 'migration' }), 'squares')).toBe('migration');
  });

  it("never sends a label the player may have typed, only a landmark's generated name", () => {
    expect(placeFor(line({ source: 'landmark', placeName: 'the Sorvan Heights' }))).toEqual({
      kind: 'named',
      name: 'the Sorvan Heights',
    });
    expect(placeFor(line({ source: 'cairn', placeName: 'meet me at 9, call 555' }))).toEqual({
      kind: 'cairn',
    });
    expect(placeFor(line({ source: 'pin', placeName: 'Home' }))).toEqual({ kind: 'pin' });
    expect(placeFor(line({ source: 'spot', placeName: 'Spot 1' }))).toEqual({ kind: 'spot' });
    // A landmark whose name is not shaped like a generated one goes without its name.
    expect(placeFor(line({ source: 'landmark', placeName: 'Gate 7 (north)' }))).toEqual({
      kind: 'spot',
    });
    expect(placeFor(line({ kind: 'season-turn' }))).toEqual({ kind: 'ring' });
  });
});

describe('quiet hours', () => {
  it('reads the clock in the given time zone', () => {
    expect(localMinutes(NOON, UTC)).toBe(12 * 60);
    expect(localMinutes(NOON, { timeZone: 'Asia/Tokyo' })).toBe(21 * 60);
    expect(localMinutes(Date.UTC(2026, 11, 11, 0, 5), UTC)).toBe(5);
  });

  it('knows how long quiet hours have left, across midnight or not', () => {
    const at = (h: number, m = 0) => Date.UTC(2026, 11, 11, h, m);
    expect(quietMinutesLeft(at(21, 59), [1320, 480], UTC)).toBe(0);
    expect(quietMinutesLeft(at(22), [1320, 480], UTC)).toBe(600);
    expect(quietMinutesLeft(at(3, 30), [1320, 480], UTC)).toBe(270);
    expect(quietMinutesLeft(at(8), [1320, 480], UTC)).toBe(0);
    expect(quietMinutesLeft(at(13), [720, 840], UTC)).toBe(60);
    expect(quietMinutesLeft(at(15), [720, 840], UTC)).toBe(0);
    // The same start and end: no quiet hours.
    expect(quietMinutesLeft(at(3), [480, 480], UTC)).toBe(0);
  });

  it('drops an alert for a place that would arrive in quiet hours', () => {
    const night = Date.UTC(2026, 11, 12, 2, 0);
    const planned = planAlerts(
      [line({ startMs: night }), line({ placeId: 'spot:b', startMs: NOON + 2 * HOUR })],
      RING,
      ALL,
      NOON,
      UTC,
    );
    expect(planned.map((p) => p.key)).toEqual(['amber-hollow|spot:b|eclipse|eclipse']);
  });

  it('moves a season turn in quiet hours to the end of them', () => {
    const night = Date.UTC(2026, 11, 12, 2, 0);
    const planned = planAlerts(
      [line({ kind: 'season-turn', detail: 'winter-refuge', startMs: night })],
      RING,
      ALL,
      NOON,
      UTC,
    );
    expect(planned).toEqual([
      {
        key: 'amber-hollow|spot:a|season-turn|season-winter-refuge',
        atMs: Date.UTC(2026, 11, 12, 8, 0),
        template: 'season-winter-refuge',
        ring: 'amber-hollow',
        place: { kind: 'ring' },
      },
    ]);
  });

  it("uses the player's own clock, not UTC", () => {
    // 13:00 UTC is 22:00 in Tokyo: quiet there, not in London.
    const start = NOON + HOUR + ALERT_LEAD_MS;
    expect(planAlerts([line({ startMs: start })], RING, ALL, NOON, UTC)).toHaveLength(1);
    expect(
      planAlerts([line({ startMs: start })], RING, ALL, NOON, { timeZone: 'Asia/Tokyo' }),
    ).toHaveLength(0);
  });
});

describe('planning', () => {
  it('asks ten minutes ahead, on a whole minute', () => {
    const [alert] = planAlerts([line({ startMs: NOON + HOUR + 12_345 })], RING, ALL, NOON, UTC);
    expect(alert?.atMs).toBe(NOON + HOUR - ALERT_LEAD_MS);
    expect(alert?.template).toBe('eclipse');
    expect(alert?.place).toEqual({ kind: 'spot' });
  });

  it('skips kinds that are off, events under way, paused clocks and events too close or too far', () => {
    const lines = [
      line({ kind: 'first-light', placeId: 'spot:off' }),
      line({ placeId: 'spot:now', inProgress: true }),
      line({ placeId: 'spot:paused', startMs: null }),
      line({ placeId: 'spot:close', startMs: NOON + ALERT_LEAD_MS + MIN }),
      line({ placeId: 'spot:far', startMs: NOON + 8 * 86_400_000 }),
      line({ placeId: 'spot:good' }),
    ];
    const planned = planAlerts(lines, RING, { kinds: ['eclipse'], quiet: [0, 0] }, NOON, UTC);
    expect(planned.map((p) => p.key)).toEqual(['amber-hollow|spot:good|eclipse|eclipse']);
  });

  it('plans at most three for one day and six in all, soonest first', () => {
    const lines: UpcomingLine[] = [];
    for (let day = 0; day < 4; day++) {
      for (let i = 0; i < 5; i++) {
        lines.push(
          line({
            placeId: `spot:d${day}-${i}`,
            startMs: Date.UTC(2026, 11, 11 + day, 14 + i, 0),
          }),
        );
      }
    }
    const planned = planAlerts(lines.reverse(), RING, ALL, NOON, UTC);
    expect(planned).toHaveLength(MAX_PENDING_ALERTS);
    expect(planned.map((p) => p.key.split('|')[1])).toEqual([
      'spot:d0-0',
      'spot:d0-1',
      'spot:d0-2',
      'spot:d1-0',
      'spot:d1-1',
      'spot:d1-2',
    ]);
    const perDay = new Map<number, number>();
    for (const p of planned) {
      const d = Math.floor(p.atMs / 86_400_000);
      perDay.set(d, (perDay.get(d) ?? 0) + 1);
    }
    expect(Math.max(...perDay.values())).toBe(MAX_ALERTS_PER_DAY);
  });
});

describe('keeping the server in step', () => {
  const planned = planAlerts(
    [line(), line({ placeId: 'spot:b', startMs: NOON + 3 * HOUR })],
    RING,
    ALL,
    NOON,
    UTC,
  );
  const [first, second] = planned as [(typeof planned)[0], (typeof planned)[0]];

  it('adds what is missing and keeps what is right', () => {
    const fresh = reconcile(planned, [], 'amber-hollow', NOON);
    expect(fresh.add).toEqual(planned);
    const held = [{ id: 'a', key: first.key, ring: 'amber-hollow', atMs: first.atMs + 30_000 }];
    const next = reconcile(planned, held, 'amber-hollow', NOON);
    expect(next.keep).toEqual(held);
    expect(next.cancel).toEqual([]);
    expect(next.add).toEqual([second]);
  });

  it('cancels an alert whose event moved or is no longer wanted', () => {
    const held = [
      { id: 'moved', key: first.key, ring: 'amber-hollow', atMs: first.atMs + 20 * MIN },
      {
        id: 'unwanted',
        key: 'amber-hollow|spot:z|eclipse|eclipse',
        ring: 'amber-hollow',
        atMs: NOON + HOUR,
      },
    ];
    const next = reconcile(planned, held, 'amber-hollow', NOON);
    expect(next.cancel.map((s) => s.id)).toEqual(['moved', 'unwanted']);
    expect(next.add).toEqual(planned);
  });

  it("leaves other rings' alerts alone, counts them against the six, and forgets ones already due", () => {
    const elsewhere = Array.from({ length: 5 }, (_, i) => ({
      id: `e${i}`,
      key: `other-ring|spot:${i}|eclipse|eclipse`,
      ring: 'other-ring',
      atMs: NOON + (i + 1) * HOUR,
    }));
    const past = { id: 'past', key: 'other-ring|x', ring: 'other-ring', atMs: NOON - MIN };
    const next = reconcile(planned, [...elsewhere, past], 'amber-hollow', NOON);
    expect(next.elsewhere).toEqual(elsewhere);
    expect(next.cancel).toEqual([]);
    expect(next.add).toEqual([first]);
  });

  it('rejects realTime:false, solves DST quiet transitions cleanly, and deduplicates ring-wide/duplicate rows', () => {
    // 1. Never plans alerts on non-real-time rings or invalid timestamps.
    expect(planAlerts([line()], { ...RING, realTime: false }, ALL, NOON, UTC)).toEqual([]);
    expect(planAlerts([line({ startMs: Number.NaN })], RING, ALL, NOON, UTC)).toEqual([]);

    // 2. DST spring-forward (2026-03-08 America/New_York: 02:00 jumps to 03:00).
    // Quiet 22:00..08:00; ring-wide turn at 01:30 EST must move cleanly to 08:00 EDT (12:00 UTC), not 09:00 EDT!
    const estPreSpring = Date.UTC(2026, 2, 8, 5, 0, 0); // 00:00 EST Mar 8
    const springQuietTurnMs = Date.UTC(2026, 2, 8, 6, 30, 0); // 01:30 EST Mar 8
    const springPlanned = planAlerts(
      [line({ kind: 'season-turn', detail: 'spring-bloom', startMs: springQuietTurnMs })],
      RING,
      ALL,
      estPreSpring,
      { timeZone: 'America/New_York' },
    );
    expect(springPlanned).toHaveLength(1);
    expect(localMinutes(springPlanned[0]?.atMs ?? 0, { timeZone: 'America/New_York' })).toBe(
      8 * 60,
    );

    // 3. DST fall-back (2026-11-01 America/New_York: 02:00 falls back to 01:00).
    // Quiet turn at 00:30 EDT (04:30 UTC) must cross the extra hour to 08:00 EST (13:00 UTC), not stop at 07:00 EST!
    const edtPreFall = Date.UTC(2026, 10, 1, 4, 0, 0); // 00:00 EDT Nov 1
    const fallQuietTurnMs = Date.UTC(2026, 10, 1, 5, 30, 0); // 01:30 EDT Nov 1
    const fallPlanned = planAlerts(
      [line({ kind: 'season-turn', detail: 'winter-refuge', startMs: fallQuietTurnMs })],
      RING,
      ALL,
      edtPreFall,
      { timeZone: 'America/New_York' },
    );
    expect(fallPlanned).toHaveLength(1);
    expect(localMinutes(fallPlanned[0]?.atMs ?? 0, { timeZone: 'America/New_York' })).toBe(8 * 60);

    // 4. Deduplicates ring-wide season-turns anchored on two different places + duplicate server rows.
    const dupPlanned = planAlerts(
      [
        line({
          placeId: 'spot:a',
          kind: 'season-turn',
          detail: 'summer-peak',
          startMs: NOON + HOUR,
        }),
        line({
          placeId: 'spot:b',
          kind: 'season-turn',
          detail: 'summer-peak',
          startMs: NOON + HOUR + 10_000,
        }),
        line({ placeId: 'spot:a', kind: 'eclipse', startMs: NOON + 2 * HOUR }),
        line({ placeId: 'spot:a', kind: 'eclipse', startMs: NOON + 2 * HOUR + 5_000 }),
      ],
      RING,
      ALL,
      NOON,
      UTC,
    );
    expect(dupPlanned).toHaveLength(2);

    const dupServer = reconcile(
      [first],
      [
        { id: 'dup-1', key: first.key, ring: 'amber-hollow', atMs: first.atMs },
        { id: 'dup-2', key: first.key, ring: 'amber-hollow', atMs: first.atMs },
      ],
      'amber-hollow',
      NOON,
    );
    expect(dupServer.keep.map((s) => s.id)).toEqual(['dup-1']);
    expect(dupServer.cancel.map((s) => s.id)).toEqual(['dup-2']);
  });
});

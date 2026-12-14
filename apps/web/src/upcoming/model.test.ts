// Tests first for `web-upcoming-panel` (#4905): times are shown in local time; an event in
// progress says "now"; one line per place and kind.
import type { UpcomingEvent, UpcomingKind } from '@arcward/sim';
import { describe, expect, it } from 'vitest';
import {
  buildLines,
  eventTitle,
  formatIn,
  formatLocalClock,
  formatWhen,
  type GameClock,
  measureRate,
  migrationEvents,
  type WatchedPlace,
  wallMsFor,
} from './model.ts';
import { mountUpcomingPanel, UPCOMING_STYLE_ID } from './panel.ts';
import { loadWatched, type StorageLike, sanitizePlaceName, saveWatched } from './store.ts';

// Friday 11 December 2026, 19:30:00 UTC.
const NOW_MS = Date.UTC(2026, 11, 11, 19, 30, 0);
const CLOCK: GameClock = { nowMs: NOW_MS, nowGameS: 5_000, rate: 1 };
const POS = { ts0: 3, s: 10, u: 20, h: 0 };
const RIDGE: WatchedPlace = { id: 'pin:1', name: 'Ridge cairn', source: 'pin', pos: POS };
const COVE: WatchedPlace = { id: 'pin:2', name: 'Cove', source: 'pin', pos: POS };

function ev(kind: UpcomingKind, startS: number, endS = startS, detail = ''): UpcomingEvent {
  return { kind, startS, endS, strength: 1, where: POS, detail };
}

describe('times on the player own clock', () => {
  it('shows the same moment in the local time of whoever is looking', () => {
    const event = ev('eclipse', 5_000 + 600, 5_000 + 900, 'squares');
    const en = { locale: 'en-GB' };
    expect(formatWhen(event, CLOCK, { ...en, timeZone: 'UTC' })).toBe('in 10 min · 19:40');
    expect(formatWhen(event, CLOCK, { ...en, timeZone: 'Europe/Paris' })).toBe('in 10 min · 20:40');
    expect(formatWhen(event, CLOCK, { ...en, timeZone: 'America/Los_Angeles' })).toBe(
      'in 10 min · 11:40',
    );
    expect(formatWhen(event, CLOCK, { locale: 'en-US', timeZone: 'America/New_York' })).toBe(
      'in 10 min · 02:40 PM',
    );
  });

  it('names tomorrow and later days by the local calendar, not by UTC', () => {
    const fiveHours = NOW_MS + 5 * 3_600_000; // 00:30 UTC on Saturday
    const utc = { locale: 'en-GB', timeZone: 'UTC' };
    const la = { locale: 'en-GB', timeZone: 'America/Los_Angeles' };
    expect(formatLocalClock(fiveHours, NOW_MS, utc)).toBe('tomorrow 00:30');
    expect(formatLocalClock(fiveHours, NOW_MS, la)).toBe('16:30');
    expect(formatLocalClock(NOW_MS + 2 * 86_400_000, NOW_MS, utc)).toBe('Sun 19:30');
    expect(formatLocalClock(NOW_MS + 9 * 86_400_000, NOW_MS, utc)).toBe('Sun 20 Dec 19:30');
    const twoDays = ev('season-turn', 5_000 + 2 * 86_400, undefined, 'summer-peak');
    expect(formatWhen(twoDays, CLOCK, utc)).toBe('Sun 19:30');
  });

  it('says "now" for an event in progress, with when it ends', () => {
    const utc = { locale: 'en-GB', timeZone: 'UTC' };
    expect(formatWhen(ev('eclipse', 4_000, 5_000 + 1_800), CLOCK, utc)).toBe('now, until 20:00');
    expect(formatWhen(ev('storm', 5_000, 5_000 + 60), CLOCK, utc)).toBe('now, until 19:31');
    expect(formatWhen(ev('season-turn', 5_000), CLOCK, utc)).toBe('now');
  });

  it('follows the game clock when time is sped up or paused', () => {
    const utc = { locale: 'en-GB', timeZone: 'UTC' };
    const event = ev('eclipse', 5_000 + 3_600, 5_000 + 7_200);
    expect(formatWhen(event, { ...CLOCK, rate: 60 }, utc)).toBe('in 1 min · 19:31');
    expect(formatWhen(event, { ...CLOCK, rate: 0 }, utc)).toBe('when time runs again');
    expect(formatWhen(ev('eclipse', 4_000, 9_000), { ...CLOCK, rate: 0 }, utc)).toBe('now');
    expect(wallMsFor(5_000 + 3_600, { ...CLOCK, rate: 2 })).toBe(NOW_MS + 1_800_000);
    expect(wallMsFor(5_000 + 10, { ...CLOCK, rate: 0 })).toBeNull();
  });

  it('words a wait in minutes, hours and days', () => {
    expect(formatIn(20_000)).toBe('in 1 min');
    expect(formatIn(59 * 60_000)).toBe('in 59 min');
    expect(formatIn(120 * 60_000)).toBe('in 2 h');
    expect(formatIn(125 * 60_000)).toBe('in 2 h 5 min');
    expect(formatIn(3 * 86_400_000)).toBe('in 3 days');
  });

  it('measures how fast the game clock runs', () => {
    expect(measureRate({ ms: 0, gameS: 10 }, { ms: 1_000, gameS: 11.02 })).toBe(1);
    expect(measureRate({ ms: 0, gameS: 10 }, { ms: 1_000, gameS: 70 })).toBe(60);
    expect(measureRate({ ms: 0, gameS: 10 }, { ms: 1_000, gameS: 10 })).toBe(0);
    // A jump back to dawn, a jump of a year, readings too close together: keep what we had.
    expect(measureRate({ ms: 0, gameS: 10 }, { ms: 1_000, gameS: 2 }, 3)).toBe(3);
    expect(measureRate({ ms: 0, gameS: 10 }, { ms: 1_000, gameS: 3e8 }, 1)).toBe(1);
    expect(measureRate({ ms: 0, gameS: 10 }, { ms: 50, gameS: 10.05 }, 4)).toBe(4);
  });
});

describe('lines', () => {
  it('names the event by the ring light, the season and what falls', () => {
    expect(eventTitle(ev('eclipse', 0), 'squares')).toBe('Eclipse over');
    expect(eventTitle(ev('eclipse', 0), 'orbital')).toBe('Archlight at');
    expect(eventTitle(ev('eclipse', 0), 'artificial')).toBe('Nightfall at');
    expect(eventTitle(ev('first-light', 0), 'squares')).toBe('First light at');
    expect(eventTitle(ev('season-turn', 0, 0, 'winter-refuge'), 'squares')).toBe(
      'Winter refuge begins at',
    );
    expect(eventTitle(ev('storm', 0, 10, 'dust'), 'squares')).toBe('Dust storm over');
    expect(eventTitle(ev('migration', 0, 10, 'l2-v0'), 'squares')).toBe('The migration reaches');
  });

  it('lists the event under way or the next one per place and kind, soonest first', () => {
    const utc = { locale: 'en-GB', timeZone: 'UTC' };
    const lines = buildLines(
      [
        {
          place: RIDGE,
          events: [
            ev('eclipse', 1_000, 2_000), // over
            ev('eclipse', 5_600, 5_900),
            ev('eclipse', 9_000, 9_500), // a later one of the same kind
            ev('first-light', 5_900, 5_960),
          ],
        },
        { place: COVE, events: [ev('storm', 4_000, 6_000, 'rain'), ev('eclipse', 5_300, 5_400)] },
      ],
      'squares',
      CLOCK,
      utc,
    );
    expect(lines.map((l) => `${l.text} | ${l.when}`)).toEqual([
      'Heavy rain over Cove | now, until 19:46',
      'Eclipse over Cove | in 5 min · 19:35',
      'Eclipse over Ridge cairn | in 10 min · 19:40',
      'First light at Ridge cairn | in 15 min · 19:45',
    ]);
    expect(lines[0]?.inProgress).toBe(true);
    expect(lines[1]?.inProgress).toBe(false);
    expect(lines[2]?.key).toBe('pin:1|eclipse');
    expect(lines[2]?.startMs).toBe(NOW_MS + 600_000);
  });

  it('turns the sim worker migration forecast into lines for the place (#5053)', () => {
    const utc = { locale: 'en-GB', timeZone: 'UTC' };
    const events = migrationEvents(RIDGE, [
      { startS: 9_000, endS: 9_800, strength: 0.6, speciesId: 'l2-v1' },
      { startS: 5_300, endS: 6_200, strength: 1.4, speciesId: 'l2-v0' },
      { startS: Number.NaN, endS: 7_000, strength: 1, speciesId: 'x' },
      { startS: 8_000, endS: 7_000, strength: 1, speciesId: 'x' },
      null as never,
    ]);
    expect(events.map((e) => [e.startS, e.endS, e.strength, e.detail])).toEqual([
      [5_300, 6_200, 1, 'l2-v0'],
      [9_000, 9_800, 0.6, 'l2-v1'],
    ]);
    expect(events[0]?.where).toEqual(POS);
    expect(events[0]?.where).not.toBe(POS);
    expect(migrationEvents(RIDGE, undefined)).toEqual([]);
    const lines = buildLines(
      [{ place: RIDGE, events: [ev('eclipse', 5_600, 5_900), ...events] }],
      'squares',
      CLOCK,
      utc,
    );
    expect(lines.map((l) => `${l.text} | ${l.when}`)).toEqual([
      'The migration reaches Ridge cairn | in 5 min · 19:35',
      'Eclipse over Ridge cairn | in 10 min · 19:40',
    ]);
    expect(lines[0]?.key).toBe('pin:1|migration');
    expect(lines[0]?.ringWide).toBe(false);
  });

  it('lists a season turn once for the ring, not once per place', () => {
    const turn = ev('season-turn', 6_000, 6_000, 'summer-peak');
    const lines = buildLines(
      [
        { place: RIDGE, events: [turn, ev('eclipse', 7_000, 7_100)] },
        { place: COVE, events: [turn] },
      ],
      'squares',
      CLOCK,
      { locale: 'en-GB', timeZone: 'UTC' },
    );
    expect(lines.map((l) => [l.text, l.ringWide])).toEqual([
      ['Summer peak begins across the ring', true],
      ['Eclipse over Ridge cairn', false],
    ]);
  });

  it('never shows more than ten lines', () => {
    const many = Array.from({ length: 8 }, (_, i) => ({
      place: { ...RIDGE, id: `pin:${i}`, name: `Place ${i}` },
      events: [ev('eclipse', 6_000 + i), ev('first-light', 7_000 + i)],
    }));
    expect(buildLines(many, 'squares', CLOCK)).toHaveLength(10);
    expect(buildLines([], 'squares', CLOCK)).toEqual([]);
  });
});

describe('watched places store', () => {
  function memory(): StorageLike & { data: Map<string, string> } {
    const data = new Map<string, string>();
    return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };
  }

  it('saves per ring and loads back', () => {
    const storage = memory();
    expect(saveWatched('ring-a', [RIDGE, COVE], storage)).toBe(true);
    expect(loadWatched('ring-a', storage)).toEqual([RIDGE, COVE]);
    expect(loadWatched('ring-b', storage)).toEqual([]);
    expect([...storage.data.keys()]).toEqual(['arcward.upcoming.watch.v1:ring-a']);
  });

  it('keeps at most eight, drops broken rows and cleans names', () => {
    const storage = memory();
    const many = Array.from({ length: 12 }, (_, i) => ({ ...RIDGE, id: `pin:${i}` }));
    saveWatched('r', many, storage);
    expect(loadWatched('r', storage)).toHaveLength(8);
    storage.setItem(
      'arcward.upcoming.watch.v1:r',
      JSON.stringify([
        { id: 'a', name: ' two\nlines\u0000 ', source: 'pin', pos: POS },
        { id: 'a', name: 'duplicate', source: 'pin', pos: POS },
        { id: 'b', name: 'bad pos', source: 'pin', pos: { ts0: 1, s: 'x', u: 0, h: 0 } },
        { id: 'c', name: 'bad source', source: 'server', pos: POS },
        'nonsense',
      ]),
    );
    expect(loadWatched('r', storage)).toEqual([
      { id: 'a', name: 'two lines', source: 'pin', pos: POS },
    ]);
    storage.setItem('arcward.upcoming.watch.v1:r', '{not json');
    expect(loadWatched('r', storage)).toEqual([]);
    expect(loadWatched('r', null)).toEqual([]);
    expect(sanitizePlaceName('x'.repeat(80))).toHaveLength(48);
    expect(sanitizePlaceName('   ')).toBe('Watched place');
  });

  it('reports a refused write instead of throwing', () => {
    const full: StorageLike = {
      getItem: () => null,
      setItem: () => {
        throw new Error('quota');
      },
    };
    expect(saveWatched('r', [RIDGE], full)).toBe(false);
  });

  it('elevates expanded floating panel onto popover rung and enforces 44px coarse/mobile targets (#6082)', () => {
    const byId = new Map<string, Record<string, unknown>>();
    const makeEl = (tag: string): Record<string, unknown> => {
      const classes = new Set<string>();
      const el: Record<string, unknown> = {
        tagName: tag.toUpperCase(),
        id: '',
        textContent: '',
        hidden: false,
        disabled: false,
        dataset: {},
        style: {},
        classList: {
          add: (...c: string[]) => {
            for (const x of c) classes.add(x);
          },
          remove: (...c: string[]) => {
            for (const x of c) classes.delete(x);
          },
          contains: (c: string) => classes.has(c),
        },
        setAttribute: () => {},
        getAttribute: () => null,
        addEventListener: () => {},
        appendChild: (c: Record<string, unknown>) => {
          const id = c.id as string | undefined;
          if (id) byId.set(id, c);
          return c;
        },
        append: (...cs: Record<string, unknown>[]) => {
          for (const c of cs) {
            const id = c.id as string | undefined;
            if (id) byId.set(id, c);
          }
        },
        remove: () => {},
        querySelector: () => null,
      };
      return el;
    };
    const fakeDoc = {
      head: makeEl('head'),
      body: makeEl('body'),
      getElementById: (id: string) => byId.get(id) ?? null,
      createElement: (tag: string) => makeEl(tag),
      querySelector: () => null,
    } as unknown as Document;

    const panel = mountUpcomingPanel(fakeDoc, {
      onWaypoint: () => {},
      onToggleWatch: () => {},
      onWatchHere: () => {},
    });
    const styleEl = byId.get(UPCOMING_STYLE_ID) as { textContent?: string } | undefined;
    const css = styleEl?.textContent ?? '';
    expect(css).toContain(
      '.aw-upcoming.aw-upcoming-floating[open],.aw-upcoming.aw-upcoming-floating:has(> details[open]){z-index:var(--aw-z-hud-popover, 50)}',
    );
    expect(css).toContain('@media (max-width:640px),(pointer:coarse)');
    expect(css).toContain(
      '.aw-upcoming.aw-upcoming button,.aw-upcoming.aw-upcoming summary{min-height:44px;padding:6px 12px}',
    );
    panel.remove();
  });
});

import { describe, expect, it, vi } from 'vitest';
import { COLD_FIRE_HOME_MS, DAY_THREAD_STORAGE_KEY, goHome, homeFromFrontPage } from './home.ts';
import { buildReturnNote, formatMoment, type ReturnNoteInput } from './note.ts';
import { OFFER_AFTER_PLAY_MS, OfferTiming } from './offer.ts';
import {
  type DayThreadRecord,
  EMPTY_RECORD,
  type FireMark,
  type GroveMark,
  loadRecord,
  saveRecord,
} from './record.ts';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = Date.UTC(2026, 11, 22, 20, 0);
const pos = { ts0: 3, s: 1, u: 2, h: 40 };
const fire: FireMark = {
  ringKey: 'k1',
  id: 'f1',
  pos,
  path: '/r/amber-hollow/hal-bo/130.4,0.4?t=0.7&class=small&terrainVersion=2',
  markedMs: NOW - DAY,
  endsMs: NOW + 5 * HOUR,
};
const grove: GroveMark = {
  ringKey: 'k2',
  id: 'g1',
  pos,
  path: '/r/long-meadow',
  markedMs: NOW - 3 * DAY,
  plant: 'Frost larch',
  plantedMs: NOW - 3 * DAY,
  trouble: '',
};
const rec = (more: Partial<DayThreadRecord>): DayThreadRecord => ({
  lastSeenMs: NOW - DAY,
  lastOfferMs: 0,
  ...more,
});
const storageOf = (text: string | null) => ({
  text,
  getItem() {
    return this.text;
  },
  setItem(_k: string, v: string) {
    this.text = v;
  },
});

describe('the saved record', () => {
  it('reads back what it saved', () => {
    const s = storageOf(null);
    const r = rec({ fire, grove });
    saveRecord(r, s);
    expect(loadRecord(s)).toEqual(r);
    expect(DAY_THREAD_STORAGE_KEY).toBe('arcward.day-thread.v1');
  });

  it('treats damage and tampering as nothing left', () => {
    expect(loadRecord(null)).toEqual(EMPTY_RECORD);
    expect(loadRecord(storageOf('{nope'))).toEqual(EMPTY_RECORD);
    for (const path of ['//evil.example/r/x', 'https://evil.example', '/w/shared', '/admin']) {
      const s = storageOf(JSON.stringify({ fire: { ...fire, path }, grove: { ...grove, path } }));
      expect(loadRecord(s)).toEqual(EMPTY_RECORD);
    }
    const s = storageOf(JSON.stringify({ grove: { ...grove, plant: '<b>x</b>' } }));
    expect(loadRecord(s).grove).toBeUndefined();
  });
});

describe('where the front page leads', () => {
  const home = (path: string, search: string, r: DayThreadRecord, at = NOW) =>
    homeFromFrontPage(path, search, JSON.stringify(r), at);

  it('goes to the latest mark, with the page switches carried over', () => {
    expect(home('/', '', rec({ fire, grove }))).toBe(fire.path);
    expect(home('/', '?flags=fly,no-first-light&q=low', rec({ fire }))).toBe(
      `${fire.path}&flags=fly,no-first-light&q=low`,
    );
    expect(home('/', '?q=low', rec({ grove }))).toBe('/r/long-meadow?q=low');
  });

  it('opens a new ring for a player who left nothing, or asked for something else', () => {
    expect(home('/', '', rec({}))).toBeUndefined();
    expect(home('/r/other', '', rec({ fire }))).toBeUndefined();
    for (const bad of ['//evil.example/r/x', 'https://evil.example', '/w/shared', '/admin']) {
      expect(home('/', '', rec({ fire: { ...fire, path: bad } }))).toBeUndefined();
    }
    expect(homeFromFrontPage('/', '', '{nope', NOW)).toBeUndefined();
    expect(home('/', '?class=great', rec({ fire }))).toBeUndefined();
  });

  it('moves the address before the game reads it, unless the flag is off', () => {
    const lit = { ...fire, endsMs: Date.now() + 1000 };
    vi.stubGlobal('localStorage', storageOf(JSON.stringify(rec({ fire: lit }))));
    const root = { dataset: {} } as HTMLElement;
    const visit = (search: string): string[] => {
      const seen: string[] = [];
      goHome(
        { pathname: '/', search } as Location,
        {
          state: null,
          replaceState: (_s: unknown, _t: string, url: string) => seen.push(url),
        } as unknown as History,
        root,
      );
      return seen;
    };
    expect(visit('?flags=no-day-thread')).toEqual([]);
    expect(visit('?flags=-day-thread')).toEqual([]);
    expect(root.dataset.cameHome).toBeUndefined();
    expect(visit('')).toEqual([fire.path]);
    expect(root.dataset.cameHome).toBe('');
    vi.unstubAllGlobals();
  });

  it('forgets a fire a week after it went out, but not a grove', () => {
    const late = fire.endsMs + COLD_FIRE_HOME_MS + 1;
    expect(home('/', '', rec({ fire }), late)).toBeUndefined();
    expect(home('/', '', rec({ fire, grove }), late)).toBe(grove.path);
  });
});

describe('the note on return', () => {
  const input = (more: Partial<ReturnNoteInput>): ReturnNoteInput => ({
    record: rec({}),
    nowMs: NOW,
    ringKey: 'k1',
    ringTitle: 'Amber Hollow',
    atFire: true,
    atGrove: false,
    canPlant: true,
    hrefFor: (p) => p,
    locale: 'en-GB',
    timeZone: 'UTC',
    ...more,
  });
  const today = { title: 'Basne Gen', href: '/day/2026-12-22' };

  it('says nothing to a new player or within the same sitting', () => {
    expect(buildReturnNote(input({ record: rec({ lastSeenMs: 0 }), today }))).toBeUndefined();
    const recent = rec({ lastSeenMs: NOW - HOUR, fire });
    expect(buildReturnNote(input({ record: recent, today }))).toBeUndefined();
  });

  it('offers wood for a burning fire and a relight for a cold one', () => {
    const burning = buildReturnNote(input({ record: rec({ fire, grove }) }));
    expect(burning?.title).toBe('Welcome back to Amber Hollow');
    expect(burning?.lines[0]).toEqual({
      id: 'fire',
      text: 'Your fire is still burning, with 5 h left.',
      action: { kind: 'feed', label: 'Add wood' },
    });
    const cold = { ...fire, endsMs: NOW - 12 * HOUR };
    expect(buildReturnNote(input({ record: rec({ fire: cold }) }))?.lines[0]).toMatchObject({
      text: 'Your fire went out at 08:00.',
      action: { kind: 'relight' },
    });
    const far = buildReturnNote(input({ record: rec({ fire }), atFire: false }));
    expect(far?.lines[0]?.action).toMatchObject({ kind: 'way', mark: 'fire' });
  });

  it('tells how a grove on another ring is doing and links to it', () => {
    const line = (more: Partial<GroveMark>) =>
      buildReturnNote(input({ record: rec({ grove: { ...grove, ...more } }) }))?.lines[0];
    expect(line({})).toEqual({
      id: 'grove',
      text: 'Your frost larch on Long Meadow is 3 days old. Saplings in 4 days.',
      action: { kind: 'go', label: 'Go there', href: '/r/long-meadow' },
    });
    expect(line({ plantedMs: NOW - 29 * DAY })?.text).toContain('29 days old. A grove in 1 day.');
    expect(line({ plantedMs: NOW - 31 * DAY })?.text).toContain('has grown into a grove');
    expect(line({ trouble: 'too dry here' })?.text).toContain('is struggling: too dry here');
  });

  it("gives a returning player who left nothing only today's ring", () => {
    const note = buildReturnNote(input({ today }));
    expect(note?.title).toBe('Welcome back');
    expect(note?.lines.map((l) => l.id)).toEqual(['today']);
    expect(buildReturnNote(input({}))).toBeUndefined();
  });

  it('never has more than three lines', () => {
    expect(buildReturnNote(input({ record: rec({ fire }), today }))?.lines).toHaveLength(3);
    expect(buildReturnNote(input({ record: rec({ fire, grove }), today }))?.lines).toHaveLength(3);
  });

  it('names moments on the player’s own clock', () => {
    const at = (ms: number, zone = 'UTC') => formatMoment(ms, NOW, 'en-GB', zone);
    expect(at(NOW + 2 * HOUR)).toBe('at 22:00');
    expect(at(NOW + 12 * HOUR)).toBe('tomorrow at 08:00');
    expect(at(NOW + 2 * HOUR, 'Europe/Athens')).toBe('tomorrow at 00:00');
    expect(at(NOW - 2 * DAY)).toBe('on Sunday at 20:00');
  });
});

describe('when a fire is offered', () => {
  const play = (t: OfferTiming, ms: number, more = {}, lastOfferMs = 0, from = NOW) => {
    let hits = 0;
    for (let at = from; at <= from + ms; at += 1000) {
      const s = { nowMs: at, movedM: 0, walking: true, busy: false, ...more };
      if (t.sample(s, lastOfferMs)) hits++;
    }
    return hits;
  };

  it('comes once, after some play and standing still', () => {
    const t = new OfferTiming();
    expect(play(t, OFFER_AFTER_PLAY_MS - 1000)).toBe(0);
    expect(play(t, OFFER_AFTER_PLAY_MS, {}, 0, NOW + OFFER_AFTER_PLAY_MS)).toBe(1);
  });

  it('waits while moving, flying or busy, and within 20 hours of the last', () => {
    const long = 2 * OFFER_AFTER_PLAY_MS;
    expect(play(new OfferTiming(), long, { movedM: 3 })).toBe(0);
    expect(play(new OfferTiming(), long, { walking: false })).toBe(0);
    expect(play(new OfferTiming(), long, { busy: true })).toBe(0);
    expect(play(new OfferTiming(), long, {}, NOW - 10 * HOUR)).toBe(0);
    expect(play(new OfferTiming(), long, {}, NOW - 21 * HOUR)).toBe(1);
  });

  it('does not count a hidden tab as play, and can try again', () => {
    const t = new OfferTiming();
    t.sample({ nowMs: NOW, movedM: 0, walking: true, busy: false }, 0);
    expect(play(t, 5000, {}, 0, NOW + HOUR)).toBe(0);
    expect(play(t, OFFER_AFTER_PLAY_MS, {}, 0, NOW + HOUR + 5000)).toBe(1);
    t.retry();
    expect(play(t, 5000, {}, 0, NOW + HOUR + OFFER_AFTER_PLAY_MS + 5000)).toBe(1);
  });
});

import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { formatAddress, parseAddress } from '../address.ts';
import { normaliseRingName } from '../names.ts';
import { dateOfDay, dayNumber, dayOf, msUntilNextDay, ringOfTheDay } from './daily.ts';
import { DAILY_DECK_SIZE, DAILY_NAME_CYCLE_DAYS, DAILY_POOL } from './pool.ts';

const START = '2026-12-11';

function run(from: string, days: number) {
  const first = dayNumber(from);
  if (first === undefined) throw new Error('bad start');
  return Array.from({ length: days }, (_, i) => ringOfTheDay(dateOfDay(first + i)));
}

describe('dates', () => {
  it('dayNumber counts whole UTC days from 1970-01-01', () => {
    expect(dayNumber('1970-01-01')).toBe(0);
    expect(dayNumber('1970-01-02')).toBe(1);
    expect(dayNumber('1969-12-31')).toBe(-1);
    expect(dayNumber('2026-12-11')).toBe(Date.UTC(2026, 11, 11) / 86_400_000);
  });

  it('agrees with Date for every day of 2023 to 2032 and round-trips', () => {
    const first = Date.UTC(2023, 0, 1) / 86_400_000;
    const last = Date.UTC(2032, 11, 31) / 86_400_000;
    for (let d = first; d <= last; d++) {
      const iso = new Date(d * 86_400_000).toISOString().slice(0, 10);
      expect(dateOfDay(d)).toBe(iso);
      expect(dayNumber(iso)).toBe(d);
    }
  });

  it('handles leap days and the year end', () => {
    expect(dayNumber('2028-02-29')).toBe(Date.UTC(2028, 1, 29) / 86_400_000);
    expect(dayNumber('2027-02-29')).toBeUndefined();
    expect(dayNumber('2100-02-29')).toBeUndefined(); // 2100 is not a leap year
    expect(dayNumber('2000-02-29')).toBe(Date.UTC(2000, 1, 29) / 86_400_000);
    const eve = dayNumber('2026-12-31');
    expect(eve).toBeDefined();
    expect(dateOfDay((eve as number) + 1)).toBe('2027-01-01');
    expect(dateOfDay((dayNumber('2028-02-28') as number) + 1)).toBe('2028-02-29');
    expect(dateOfDay((dayNumber('2028-02-29') as number) + 1)).toBe('2028-03-01');
    expect(ringOfTheDay('2028-02-29').date).toBe('2028-02-29');
    expect(ringOfTheDay('2026-12-31').ring).not.toBe(ringOfTheDay('2027-01-01').ring);
  });

  it.each([
    '',
    'today',
    '2026-12-1',
    '2026-1-11',
    '26-12-11',
    '2026-13-01',
    '2026-00-10',
    '2026-12-00',
    '2026-12-32',
    '2026-04-31',
    '2026/12/11',
    ' 2026-12-11',
    '2026-12-11T00:00:00Z',
    '0000-01-01',
    '２０２６-12-11',
  ])('refuses %j', (bad) => {
    expect(dayNumber(bad)).toBeUndefined();
    expect(() => ringOfTheDay(bad)).toThrow(RangeError);
  });

  it('refuses values that are not strings', () => {
    for (const bad of [undefined, null, 20261211, {}, new Date()]) {
      expect(dayNumber(bad as unknown as string)).toBeUndefined();
      expect(() => ringOfTheDay(bad as unknown as string)).toThrow(RangeError);
    }
  });

  it('dayOf is the UTC date of an instant, whatever the local time zone', () => {
    expect(dayOf(Date.UTC(2026, 11, 11, 0, 0, 0, 0))).toBe('2026-12-11');
    expect(dayOf(Date.UTC(2026, 11, 11, 23, 59, 59, 999))).toBe('2026-12-11');
    expect(dayOf(Date.UTC(2026, 11, 12, 0, 0, 0, 0))).toBe('2026-12-12');
    expect(dayOf(new Date('2026-12-31T23:59:59.999Z'))).toBe('2026-12-31');
    expect(dayOf(new Date('2027-01-01T00:00:00+14:00'))).toBe('2026-12-31');
    expect(dayOf(new Date('2028-02-29T12:00:00-11:00'))).toBe('2028-02-29');
    expect(dayOf(-1)).toBe('1969-12-31');
    expect(typeof dayOf()).toBe('string');
    expect(() => dayOf(Number.NaN)).toThrow(RangeError);
    expect(() => dayOf(new Date('nope'))).toThrow(RangeError);
    expect(() => dayOf(8.64e15)).toThrow(RangeError); // year 275760
  });

  it('msUntilNextDay counts down to 00:00 UTC', () => {
    expect(msUntilNextDay(Date.UTC(2026, 11, 11, 0, 0, 0, 0))).toBe(86_400_000);
    expect(msUntilNextDay(Date.UTC(2026, 11, 11, 23, 59, 59, 999))).toBe(1);
    expect(msUntilNextDay(new Date('2026-12-11T12:00:00Z'))).toBe(43_200_000);
    expect(msUntilNextDay(-1)).toBe(1);
    expect(() => msUntilNextDay(Number.NaN)).toThrow(RangeError);
  });
});

describe('the pool (design 51, RD2)', () => {
  it('is data whose shares fill the deck exactly', () => {
    expect(DAILY_POOL.reduce((n, e) => n + e.perDeck, 0)).toBe(DAILY_DECK_SIZE);
    expect(new Set(DAILY_POOL.map((e) => e.kind)).size).toBe(DAILY_POOL.length);
    expect(Object.isFrozen(DAILY_POOL)).toBe(true);
  });

  it('never offers a great ring, and offers a cylinder one day in ten', () => {
    expect(DAILY_POOL.some((e) => e.overrides.ringClass === 'great')).toBe(false);
    // Every entry names its class: a bare name could draw a great ring from its seed.
    for (const e of DAILY_POOL) expect(e.overrides.ringClass).toBeTypeOf('string');
    const cylinders = DAILY_POOL.filter((e) => e.overrides.ends === 'caps');
    expect(cylinders.reduce((n, e) => n + e.perDeck, 0) / DAILY_DECK_SIZE).toBe(0.1);
    const small = DAILY_POOL.filter((e) => e.kind === 'small' || e.kind === 'bishop');
    expect(small.reduce((n, e) => n + e.perDeck, 0) / DAILY_DECK_SIZE).toBeGreaterThanOrEqual(0.5);
  });
});

describe('ringOfTheDay', () => {
  it('is the same for the same date, every time', () => {
    const a = ringOfTheDay(START);
    const b = ringOfTheDay(START);
    expect(a).toEqual(b);
    expect(a.date).toBe(START);
    expect(a.day).toBe(dayNumber(START));
  });

  // Pinned so that a change to the draw is noticed: links to past days are meant to keep
  // working (decision 0008). If this fails, the calendar of past days changes for everyone.
  it('pins the first days', () => {
    expect(run(START, 3).map((r) => formatAddress(r.address))).toMatchInlineSnapshot(`
      [
        "/r/lokon-fintis?class=orbital",
        "/r/bukes-kulpo?class=small",
        "/r/rakar-heza?class=bishop",
      ]
    `);
  });

  it('over 1,000 consecutive days: no ring repeats within 365 days', () => {
    const rings = run(START, 1000);
    const lastSeen = new Map<string, number>();
    for (const r of rings) {
      const prev = lastSeen.get(r.ring);
      if (prev !== undefined) expect(r.day - prev).toBeGreaterThan(365);
      lastSeen.set(r.ring, r.day);
    }
    // Stronger than asked: all 1,000 are distinct, as addresses too.
    expect(lastSeen.size).toBe(1000);
    expect(new Set(rings.map((r) => formatAddress(r.address))).size).toBe(1000);
    expect(DAILY_NAME_CYCLE_DAYS).toBeGreaterThan(365);
  });

  it('first words cannot repeat inside the name cycle, from any start', () => {
    for (const start of [-DAILY_NAME_CYCLE_DAYS - 7, -3, 0, 20_000, 2_000_000]) {
      const seen = new Set<string>();
      for (let d = start; d < start + 2000; d++) {
        seen.add(ringOfTheDay(dateOfDay(d)).ring.split('-')[0] as string);
      }
      expect(seen.size).toBe(2000);
    }
  });

  it('over 1,000 consecutive days: the class mix is within the stated shares', () => {
    // From several starts, so the result does not lean on where a deck begins.
    for (const from of [START, '2026-12-14', '2031-03-09', '1999-12-27']) {
      const counts = new Map<string, number>();
      for (const r of run(from, 1000)) counts.set(r.kind, (counts.get(r.kind) ?? 0) + 1);
      for (const e of DAILY_POOL) {
        const share = (counts.get(e.kind) ?? 0) / 1000;
        // At most one part-dealt deck at each end of the window.
        expect(Math.abs(share - e.perDeck / DAILY_DECK_SIZE)).toBeLessThanOrEqual(0.01);
      }
      expect([...counts.keys()].sort()).toEqual(DAILY_POOL.map((e) => e.kind).sort());
    }
  });

  it('every deck of ten days holds each kind exactly its share of times, in a varied order', () => {
    const first = dayNumber('2026-12-11') as number;
    const deckStart = first - (((first % DAILY_DECK_SIZE) + DAILY_DECK_SIZE) % DAILY_DECK_SIZE);
    const orders = new Set<string>();
    for (let deck = 0; deck < 200; deck++) {
      const kinds = Array.from(
        { length: DAILY_DECK_SIZE },
        (_, i) => ringOfTheDay(dateOfDay(deckStart + deck * DAILY_DECK_SIZE + i)).kind,
      );
      for (const e of DAILY_POOL) {
        expect(kinds.filter((k) => k === e.kind).length).toBe(e.perDeck);
      }
      orders.add(kinds.join(','));
    }
    expect(orders.size).toBeGreaterThan(150);
  });

  it('every ring is a clean, normalised address that survives a round trip', () => {
    for (const r of run(START, 1000)) {
      expect(r.ring).toMatch(/^[a-z]+-[a-z]+$/);
      expect(normaliseRingName(r.ring)).toBe(r.ring);
      const entry = DAILY_POOL.find((e) => e.kind === r.kind);
      expect(r.address.overrides).toEqual(entry?.overrides);
      expect(r.address.ring).toBe(r.ring);
      expect(r.address.flags).toEqual([]);
      const url = formatAddress(r.address);
      expect(url.startsWith(`/r/${r.ring}?class=`)).toBe(true);
      expect(parseAddress(url)).toEqual(r.address);
    }
  });

  it('hands out a fresh address each time, so a caller cannot change the pool', () => {
    const a = ringOfTheDay(START);
    a.address.overrides.ringClass = 'great';
    a.address.flags.push('x');
    const b = ringOfTheDay(START);
    expect(b.address.overrides.ringClass).not.toBe('great');
    expect(b.address.flags).toEqual([]);
    expect(DAILY_POOL.some((e) => e.overrides.ringClass === 'great')).toBe(false);
  });

  it('works far in the past and the future', () => {
    for (const d of ['0001-01-01', '1969-12-31', '1970-01-01', '9999-12-31']) {
      const r = ringOfTheDay(d);
      expect(r.date).toBe(d);
      expect(dateOfDay(r.day)).toBe(d);
      expect(r.ring).toMatch(/^[a-z]+-[a-z]+$/);
    }
  });

  it('is quick: 1,000 days in well under a second', async () => {
    const m = await measureBudget(() => {
      run(START, 1000);
    });
    console.log(`ringOfTheDay x1000: ${m.ms.toFixed(1)} ms`);
    // Budget 50 ms for 1,000 days; fails only at ten times that (AGENTS.md rule 9).
    expect(m.normalisedMs).toBeLessThan(500);
  });
});

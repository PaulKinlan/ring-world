import { formatAddress, parseAddress, ringOfTheDay } from '@arcward/address';
import { describe, expect, it } from 'vitest';
import { dayHref, markedDay, readDayMarker, resolveDayRoute, withDayMarker } from './route.ts';

const at = (iso: string) => Date.parse(iso);
const loc = (pathname: string, search = '', hash = '') => ({ pathname, search, hash });

describe('/day/ links (design 51)', () => {
  it('leaves every other path alone', () => {
    for (const p of [
      '/',
      '',
      '/r/amber-hollow',
      '/w/amber-hollow',
      '/days',
      '/day/a/b',
      '/daytime',
    ]) {
      expect(resolveDayRoute(loc(p), at('2026-12-11T12:00:00Z'))).toBeUndefined();
    }
  });

  it('/day/<date> opens that day at the ring normal address, with the day kept in the fragment', () => {
    const r = resolveDayRoute(
      loc('/day/2026-12-11', '?flags=ring-of-the-day'),
      at('2026-12-20T09:00:00Z'),
    );
    const daily = ringOfTheDay('2026-12-11');
    expect(r).toEqual({
      date: '2026-12-11',
      pathname: `/r/${daily.ring}`,
      search: '?class=orbital&flags=ring-of-the-day',
      hash: '#day=2026-12-11',
    });
    const parsed = parseAddress(`${r?.pathname}${r?.search}`);
    expect(parsed).toEqual({ ...daily.address, flags: ['ring-of-the-day'] });
  });

  it('/day/today near midnight UTC picks the right day on each side', () => {
    const before = resolveDayRoute(loc('/day/today'), at('2026-12-11T23:59:59.999Z'));
    const after = resolveDayRoute(loc('/day/today'), at('2026-12-12T00:00:00.000Z'));
    expect(before?.date).toBe('2026-12-11');
    expect(after?.date).toBe('2026-12-12');
    expect(before?.pathname).toBe(`/r/${ringOfTheDay('2026-12-11').ring}`);
    expect(after?.pathname).toBe(`/r/${ringOfTheDay('2026-12-12').ring}`);
    expect(before?.pathname).not.toBe(after?.pathname);
    // The player's own clock and time zone play no part: only the instant does.
    expect(resolveDayRoute(loc('/day/today'), at('2026-12-12T09:30:00+10:00'))?.date).toBe(
      '2026-12-11',
    );
    expect(resolveDayRoute(loc('/day/today'), at('2026-12-11T19:30:00-05:00'))?.date).toBe(
      '2026-12-12',
    );
  });

  it('/day, /day/ and /day/TODAY mean today', () => {
    const now = at('2026-12-11T12:00:00Z');
    for (const p of ['/day', '/day/', '/day/today', '/day/today/', '/day/TODAY']) {
      const r = resolveDayRoute(loc(p), now);
      expect(r?.date).toBe('2026-12-11');
      expect(r?.refused).toBeUndefined();
    }
  });

  it('refuses a future date politely: today is opened and the refusal is reported', () => {
    const now = at('2026-12-11T23:59:59Z');
    const r = resolveDayRoute(loc('/day/2026-12-12'), now);
    expect(r?.refused).toBe('future');
    expect(r?.asked).toBe('2026-12-12');
    expect(r?.date).toBe('2026-12-11');
    expect(r?.pathname).toBe(`/r/${ringOfTheDay('2026-12-11').ring}`);
    expect(r?.hash).toBe('#day=2026-12-11');
    // Tomorrow's name appears nowhere in where the page goes.
    expect(`${r?.pathname}${r?.search}${r?.hash}`).not.toContain(ringOfTheDay('2026-12-12').ring);
    // One second later the same link is fine.
    expect(resolveDayRoute(loc('/day/2026-12-12'), now + 1000)?.refused).toBeUndefined();
    expect(resolveDayRoute(loc('/day/9999-12-31'), now)?.refused).toBe('future');
  });

  it.each(['2026-02-30', 'yesterday', '2026-12-1', '20261211', '%E0%A4%A', '<script>'])(
    'answers %j with today and says it was not a date',
    (bad) => {
      const r = resolveDayRoute(loc(`/day/${bad}`), at('2026-12-11T12:00:00Z'));
      expect(r?.refused).toBe('not-a-date');
      expect(r?.date).toBe('2026-12-11');
    },
  );

  it('carries the link parameters over without overriding the ring own', () => {
    const r = resolveDayRoute(
      loc(
        '/day/2026-12-19',
        '?flags=ring-of-the-day,flag-hub&q=low&class=great&telemetry=off',
        '#x=1',
      ),
      at('2026-12-25T00:00:00Z'),
    );
    expect(r?.search).toBe(
      '?class=bishop&ends=caps&flags=ring-of-the-day,flag-hub&q=low&telemetry=off',
    );
    expect(r?.hash).toBe('#x=1&day=2026-12-19');
    const parsed = parseAddress(`${r?.pathname}${r?.search}`);
    expect('error' in parsed).toBe(false);
    if (!('error' in parsed)) {
      expect(parsed.overrides).toEqual({ ringClass: 'bishop', ends: 'caps' });
      expect(formatAddress({ ...parsed, flags: [] })).toBe(
        formatAddress(ringOfTheDay('2026-12-19').address),
      );
    }
  });
});

describe('the day marker', () => {
  it('is written once and read back', () => {
    expect(withDayMarker('', '2026-12-11')).toBe('#day=2026-12-11');
    expect(withDayMarker('#day=2026-12-01', '2026-12-11')).toBe('#day=2026-12-11');
    expect(withDayMarker('#a=1&day=2026-12-01&b', '2026-12-11')).toBe('#a=1&b&day=2026-12-11');
    expect(readDayMarker('#day=2026-12-11')).toBe('2026-12-11');
    expect(readDayMarker('#a=1&day=2028-02-29')).toBe('2028-02-29');
    expect(readDayMarker('#day=2027-02-29')).toBeUndefined();
    expect(readDayMarker('#day=today')).toBeUndefined();
    expect(readDayMarker('')).toBeUndefined();
    expect(readDayMarker('#today')).toBeUndefined();
  });

  it('counts only while the page is still on that day ring', () => {
    const d = ringOfTheDay('2026-12-11');
    expect(markedDay('#day=2026-12-11', d.ring)).toBe('2026-12-11');
    expect(markedDay('#day=2026-12-11', 'amber-hollow')).toBeUndefined();
    expect(markedDay('', d.ring)).toBeUndefined();
  });
});

describe('dayHref', () => {
  it('keeps the flags, quality and telemetry of the open page', () => {
    expect(dayHref('2026-12-11', '')).toBe('/day/2026-12-11');
    expect(dayHref('2026-12-11', '?class=small&flags=ring-of-the-day,flag-hub&q=low&t=0.5')).toBe(
      '/day/2026-12-11?flags=ring-of-the-day,flag-hub&q=low',
    );
    expect(dayHref('2026-12-11', '?telemetry=off')).toBe('/day/2026-12-11?telemetry=off');
  });

  it('round-trips through resolveDayRoute', () => {
    const href = dayHref('2026-12-13', '?class=small&flags=ring-of-the-day');
    const u = new URL(href, 'https://x.invalid');
    const r = resolveDayRoute(
      { pathname: u.pathname, search: u.search, hash: '' },
      at('2026-12-14T00:00:00Z'),
    );
    expect(r?.date).toBe('2026-12-13');
    expect(r?.search).toBe('?class=bishop&flags=ring-of-the-day');
  });
});

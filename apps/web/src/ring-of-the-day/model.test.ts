import { DAILY_POOL } from '@arcward/address';
import { describe, expect, it } from 'vitest';
import {
  compareMonth,
  FIRST_CALENDAR_DATE,
  formatCountdown,
  formatDayLong,
  formatMonth,
  kindLabel,
  localTurnTime,
  monthGrid,
  monthOf,
  progressText,
  ringTitle,
  shiftMonth,
} from './model.ts';

describe('words', () => {
  it('has a label for every entry in the pool', () => {
    for (const e of DAILY_POOL) expect(kindLabel(e.kind)).not.toBe('Ring');
    expect(kindLabel('cylinder')).toBe('Closed cylinder');
    expect(kindLabel('something-new')).toBe('Ring');
    expect(kindLabel('constructor')).toBe('Ring');
  });

  it('titles a ring name', () => {
    expect(ringTitle('lokon-fintis')).toBe('Lokon Fintis');
    expect(ringTitle('amber')).toBe('Amber');
    expect(ringTitle('')).toBe('');
  });

  it('counts down in hours and minutes', () => {
    expect(formatCountdown(86_400_000)).toBe('24 h');
    expect(formatCountdown(6 * 3_600_000 + 42 * 60_000 + 59_000)).toBe('6 h 42 min');
    expect(formatCountdown(3_600_000)).toBe('1 h');
    expect(formatCountdown(42 * 60_000)).toBe('42 min');
    expect(formatCountdown(60_000)).toBe('1 min');
    expect(formatCountdown(59_999)).toBe('under a minute');
    expect(formatCountdown(Number.NaN)).toBe('under a minute');
  });

  it('gives the turn of the day in the player local time', () => {
    const now = Date.parse('2026-12-11T12:00:00Z');
    expect(localTurnTime(now, 'en-GB', 'UTC')).toMatch(/^0?0:00$/);
    expect(localTurnTime(now, 'en-GB', 'America/Los_Angeles')).toBe('16:00');
    expect(localTurnTime(now, 'en-GB', 'Asia/Kolkata')).toMatch(/^0?5:30$/);
    expect(localTurnTime(now, 'en-US', 'Asia/Tokyo')).toMatch(/^9:00\sAM$/);
    expect(localTurnTime(now, 'en-GB', 'Not/AZone')).toBe('00:00 UTC');
  });

  it('writes dates and months in words without a time zone shifting them', () => {
    expect(formatDayLong('2026-12-11', 'en-GB')).toBe('11 December 2026');
    expect(formatDayLong('2028-02-29', 'en-GB')).toBe('29 February 2028');
    expect(formatDayLong('nope', 'en-GB')).toBe('');
    expect(formatMonth({ year: 2026, month: 12 }, 'en-GB')).toBe('December 2026');
  });

  it('describes progress', () => {
    expect(progressText(undefined)).toBe('Not explored yet');
    expect(progressText(0)).toBe('Not explored yet');
    expect(progressText(1)).toBe('1 find in your atlas');
    expect(progressText(12)).toBe('12 finds in your atlas');
  });
});

describe('the month grid', () => {
  it('steps months across a year end', () => {
    expect(shiftMonth({ year: 2026, month: 12 }, 1)).toEqual({ year: 2027, month: 1 });
    expect(shiftMonth({ year: 2027, month: 1 }, -1)).toEqual({ year: 2026, month: 12 });
    expect(shiftMonth({ year: 2026, month: 12 }, -14)).toEqual({ year: 2025, month: 10 });
    expect(monthOf('2026-12-11')).toEqual({ year: 2026, month: 12 });
    expect(compareMonth({ year: 2027, month: 1 }, { year: 2026, month: 12 })).toBeGreaterThan(0);
  });

  it('marks each day of December 2026 against today and the first day', () => {
    const g = monthGrid({ year: 2026, month: 12 }, '2026-12-14');
    expect(g.cells).toHaveLength(31);
    expect(g.leading).toBe(1); // 1 December 2026 is a Tuesday
    const states = Object.fromEntries(g.cells.map((c) => [c.dayOfMonth, c.state]));
    expect(states[1]).toBe('before');
    expect(states[10]).toBe('before');
    expect(states[11]).toBe('past');
    expect(states[13]).toBe('past');
    expect(states[14]).toBe('today');
    expect(states[15]).toBe('future');
    expect(states[31]).toBe('future');
    expect(g.cells[10]?.date).toBe(FIRST_CALENDAR_DATE);
  });

  it('knows month lengths and weekdays, leap years included', () => {
    expect(monthGrid({ year: 2028, month: 2 }, '2030-01-01').cells).toHaveLength(29);
    expect(monthGrid({ year: 2027, month: 2 }, '2030-01-01').cells).toHaveLength(28);
    expect(monthGrid({ year: 2027, month: 2 }, '2030-01-01').leading).toBe(0); // a Monday
    expect(monthGrid({ year: 2027, month: 8 }, '2030-01-01').leading).toBe(6); // a Sunday
    expect(
      monthGrid({ year: 2027, month: 1 }, '2030-01-01').cells.every((c) => c.state === 'past'),
    ).toBe(true);
  });
});

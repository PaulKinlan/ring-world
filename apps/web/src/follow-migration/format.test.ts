// Tests first for `web-follow-migration` (#4948): times are local.

import { featureName } from '@arcward/address';
import type { RingKey } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import {
  bearingWords,
  formatHerdDistance,
  formatIn,
  formatLocalWindow,
  journeyTitle,
  stageLabel,
} from './format.ts';
import { testJourney } from './test-journey.ts';

const KEY = 'test-ring' as RingKey;
// 2026-12-12 18:40 to 20:10 UTC.
const START = Date.UTC(2026, 11, 12, 18, 40);
const END = Date.UTC(2026, 11, 12, 20, 10);

describe('follow-migration words (#4948)', () => {
  it('shows a stage window in the reader’s own time zone', () => {
    const now = Date.UTC(2026, 11, 12, 12, 0);
    const london = formatLocalWindow(START, END, {
      timeZone: 'Europe/London',
      locale: 'en-GB',
      nowMs: now,
    });
    expect(london).toBe('18:40 to 20:10');
    const tokyo = formatLocalWindow(START, END, {
      timeZone: 'Asia/Tokyo',
      locale: 'en-GB',
      nowMs: now,
    });
    // 03:40 to 05:10 the next morning in Tokyo; it is still Saturday evening there now.
    expect(tokyo).toBe('Sun 03:40 to 05:10');
    const la = formatLocalWindow(START, END, {
      timeZone: 'America/Los_Angeles',
      locale: 'en-GB',
      nowMs: now,
    });
    expect(la).toBe('10:40 to 12:10');
  });

  it('names the day when the window is not today, and both days when it spans midnight', () => {
    const now = Date.UTC(2026, 11, 10, 12, 0);
    expect(formatLocalWindow(START, END, { timeZone: 'UTC', locale: 'en-GB', nowMs: now })).toBe(
      'Sat 18:40 to 20:10',
    );
    const late = Date.UTC(2026, 11, 12, 23, 30);
    const early = Date.UTC(2026, 11, 13, 1, 0);
    expect(
      formatLocalWindow(late, early, { timeZone: 'UTC', locale: 'en-GB', nowMs: late - 3600_000 }),
    ).toBe('23:30 to Sun 01:00');
    expect(formatLocalWindow(Number.NaN, END, { timeZone: 'UTC' })).toBe('');
  });

  it('says how long until, in plain words', () => {
    expect(formatIn(-5)).toBe('now');
    expect(formatIn(40)).toBe('in under a minute');
    expect(formatIn(125 * 60)).toBe('in 2 h 5 min');
    expect(formatIn(45 * 60)).toBe('in 45 min');
    expect(formatIn(3 * 3600)).toBe('in 3 h');
    expect(formatIn(50 * 3600)).toBe('in 2 days');
    expect(formatIn(Number.NaN)).toBe('');
  });

  it('formats the distance to the herd', () => {
    expect(formatHerdDistance(340)).toBe('340 m');
    expect(formatHerdDistance(3421)).toBe('3.4 km');
    expect(formatHerdDistance(120_400)).toBe('120 km');
    expect(formatHerdDistance(Number.POSITIVE_INFINITY)).toBe('');
  });

  it('labels stages by what they are and where', () => {
    const j = testJourney(KEY);
    expect(stageLabel(j.stages[0] as never)).toBe('The wintering grounds in Blue shelf');
    expect(stageLabel(j.stages[1] as never)).toBe(`The crossing at ${featureName('shore', 1234)}`);
    expect(stageLabel(j.stages[2] as never)).toBe('The summer grounds in Amber erg');
    expect(stageLabel(j.stages[3] as never)).toBe('The winter refuge in Amber erg');
  });

  it('titles a journey by where it winters and summers', () => {
    expect(journeyTitle(testJourney(KEY))).toBe('Blue shelf to Amber erg');
  });

  it('says which way the herd is from where the player is looking', () => {
    // Looking along +s (yaw 0); the herd is further along +s.
    expect(bearingWords(1000, 0, 0)).toBe('ahead');
    expect(bearingWords(-1000, 0, 0)).toBe('behind you');
    // +u is to the right when looking along +s (yaw grows towards +u), as in the render camera.
    expect(bearingWords(0, 1000, 0)).toBe('to your right');
    expect(bearingWords(0, -1000, 0)).toBe('to your left');
    expect(bearingWords(0, 1000, Math.PI / 2)).toBe('ahead');
    expect(bearingWords(0, 0, 0)).toBe('here');
  });
});

// Node tests for the year maths of the season preview (#4949).
import { describe, expect, it } from 'vitest';
import {
  bracketSeasonDayInto,
  SEASON_KEYFRAMES_HERO,
  SEASON_KEYFRAMES_LAPTOP,
  seasonKeyframeCountForQuality,
  seasonKeyframeDay,
  wrapSeasonDay,
} from './year.ts';

describe('season preview year maths', () => {
  it('wraps a day into the year', () => {
    expect(wrapSeasonDay(370, 360)).toBe(10);
    expect(wrapSeasonDay(-10, 360)).toBe(350);
    expect(wrapSeasonDay(Number.NaN, 360)).toBe(0);
    expect(wrapSeasonDay(5, 0)).toBe(0);
  });

  it('uses 24 keyframes on laptop and 36 on hero', () => {
    expect(seasonKeyframeCountForQuality('low')).toBe(SEASON_KEYFRAMES_LAPTOP);
    expect(seasonKeyframeCountForQuality('high')).toBe(SEASON_KEYFRAMES_HERO);
    expect(SEASON_KEYFRAMES_LAPTOP).toBe(24);
    expect(SEASON_KEYFRAMES_HERO).toBe(36);
  });

  it('places keyframes evenly, starting at day 0', () => {
    expect(seasonKeyframeDay(0, 24, 360)).toBe(0);
    expect(seasonKeyframeDay(1, 24, 360)).toBe(15);
    expect(seasonKeyframeDay(24, 24, 360)).toBe(0);
  });

  it('brackets a day between its two neighbours', () => {
    const out = { dayA: 0, dayB: 0, mix: 0 };
    bracketSeasonDayInto(20, 24, 360, out);
    expect(out.dayA).toBe(15);
    expect(out.dayB).toBe(30);
    expect(out.mix).toBeCloseTo(1 / 3, 9);
    bracketSeasonDayInto(352.5, 24, 360, out);
    expect(out.dayA).toBe(345);
    expect(out.dayB).toBe(0);
    expect(out.mix).toBeCloseTo(0.5, 9);
    bracketSeasonDayInto(30, 24, 360, out);
    expect(out).toEqual({ dayA: 30, dayB: 45, mix: 0 });
  });
});

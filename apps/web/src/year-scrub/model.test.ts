// Node tests for the year model (#4950).
import { describe, expect, it } from 'vitest';
import {
  clipFrameOffset,
  keyframeOffsets,
  phaseAtOffset,
  seasonNameOf,
  seasonPartOf,
  snapForReducedMotion,
  stepAutoPlay,
  timeAtOffset,
  wrapDeg,
  YEAR_PLAY_SECONDS,
  yearDateLabel,
  yearInfo,
} from './model.ts';

describe('year-scrub model', () => {
  it('names the season from the phase: 0 is mid spring, a quarter on is high summer', () => {
    expect(seasonNameOf(0)).toBe('Spring');
    expect(seasonNameOf(0.25)).toBe('Summer');
    expect(seasonNameOf(0.5)).toBe('Autumn');
    expect(seasonNameOf(0.75)).toBe('Winter');
    expect(seasonNameOf(0.9)).toBe('Spring');
    expect(seasonNameOf(-0.25)).toBe('Winter');
    expect(seasonPartOf(0.25)).toBe('Midsummer');
    expect(seasonPartOf(0.13)).toBe('Early summer');
    expect(seasonPartOf(0.36)).toBe('Late summer');
  });

  it('writes the date with the day of the year when a year has several days', () => {
    const week = yearInfo(7 * 3600, 3600);
    expect(week.days).toBe(7);
    expect(yearDateLabel(week, 0.25)).toBe('Midsummer, day 2 of 7');
    expect(yearDateLabel(week, 0.87)).toBe('Late winter, day 7 of 7');
    // A year shorter than two days has no day count.
    expect(yearDateLabel(yearInfo(3600, 3600), 0.5)).toBe('Midautumn');
    expect(yearDateLabel(yearInfo(3600, 0), 0.5)).toBe('Midautumn');
  });

  it('puts keyframes every 15 degrees from today', () => {
    const k = keyframeOffsets();
    expect(k).toHaveLength(24);
    expect(k[0]).toBe(0);
    expect(k[23]).toBe(345);
  });

  it('maps the dial to a phase and to a game time, wrapping', () => {
    expect(phaseAtOffset(0.9, 90)).toBeCloseTo(0.15, 9);
    const info = yearInfo(10_000, 1000);
    expect(timeAtOffset(info, 500, 180)).toBe(5500);
    expect(timeAtOffset(info, 500, 360)).toBe(500);
    expect(wrapDeg(-15)).toBe(345);
    expect(wrapDeg(Number.NaN)).toBe(0);
  });

  it('auto-play turns a year in 36 seconds and never moves with reduced motion', () => {
    let deg = 0;
    for (let i = 0; i < YEAR_PLAY_SECONDS * 60; i++) deg = stepAutoPlay(deg, 1 / 60, false);
    expect(Math.min(deg, 360 - deg)).toBeLessThan(0.01);
    expect(stepAutoPlay(40, 1 / 60, true)).toBe(40);
    // A long frame cannot jump the year.
    expect(stepAutoPlay(0, 30, false)).toBe(1);
  });

  it('snaps to a keyframe for reduced motion', () => {
    expect(snapForReducedMotion(22)).toBe(15);
    expect(snapForReducedMotion(23)).toBe(30);
    expect(snapForReducedMotion(355)).toBe(0);
  });

  it('a clip goes once round the year', () => {
    expect(clipFrameOffset(0, 360)).toBe(0);
    expect(clipFrameOffset(180, 360)).toBe(180);
    expect(clipFrameOffset(359, 360)).toBe(359);
  });
});

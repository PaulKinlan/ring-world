// Year maths for the season preview (#4949): days wrap, keyframes sit evenly round the year.
import { QUALITY_LEVEL_OF, type Quality } from '@arcward/core';

/** Keyframes round the year on the laptop tier and on the hero tier (design 59: 24 to 36). */
export const SEASON_KEYFRAMES_LAPTOP = 24;
export const SEASON_KEYFRAMES_HERO = 36;
/** For the lowest quality preset, where the caller wants fewer still. */
export const SEASON_KEYFRAMES_MIN = 12;

export interface SeasonBracket {
  dayA: number;
  dayB: number;
  mix: number;
}

/** `dayOfYear` wrapped into `[0, daysPerYear)`. Bad input gives 0. */
export function wrapSeasonDay(dayOfYear: number, daysPerYear: number): number {
  if (!Number.isFinite(dayOfYear) || !Number.isFinite(daysPerYear) || !(daysPerYear > 0)) return 0;
  const r = dayOfYear % daysPerYear;
  const w = r < 0 ? r + daysPerYear : r;
  return w >= daysPerYear ? 0 : w;
}

export function seasonKeyframeCountForQuality(quality: Quality): number {
  return Object.hasOwn(QUALITY_LEVEL_OF, quality) && QUALITY_LEVEL_OF[quality] === 'hero'
    ? SEASON_KEYFRAMES_HERO
    : SEASON_KEYFRAMES_LAPTOP;
}

function safeCount(count: number): number {
  return Number.isFinite(count) ? Math.max(1, Math.floor(count)) : 1;
}

/** The day of keyframe `index` when `count` keyframes are spread over the year. */
export function seasonKeyframeDay(index: number, count: number, daysPerYear: number): number {
  const n = safeCount(count);
  const i = Number.isFinite(index) ? Math.floor(index) : 0;
  const k = ((i % n) + n) % n;
  return wrapSeasonDay((k * daysPerYear) / n, daysPerYear);
}

/** The two keyframes either side of `dayOfYear` and how far between them it lies. */
export function bracketSeasonDayInto(
  dayOfYear: number,
  count: number,
  daysPerYear: number,
  out: SeasonBracket,
): SeasonBracket {
  const n = safeCount(count);
  const day = wrapSeasonDay(dayOfYear, daysPerYear);
  const step = daysPerYear > 0 ? daysPerYear / n : 1;
  const pos = day / step;
  let i = Math.floor(pos);
  if (i >= n) i = n - 1;
  out.dayA = seasonKeyframeDay(i, n, daysPerYear);
  out.dayB = seasonKeyframeDay(i + 1, n, daysPerYear);
  const mix = pos - i;
  out.mix = Math.max(0, Math.min(1, mix));
  return out;
}

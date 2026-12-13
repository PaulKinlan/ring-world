// The year, for `?flags=year-scrub` (idea G9, design 59, task web-year-scrub #4950).
// Pure: no DOM, no workers. A "year" is one full season cycle of the ring.
//
// The dial works in degrees of year past today: 0 is today, 180 is half a year on, 360 is
// today again. Keyframes sit every 15 degrees, so today is always a keyframe and turning
// the dial back to 0 is exactly the normal view.

export const YEAR_SCRUB_FLAG = 'year-scrub';
export const YEAR_KEYFRAMES = 24;
export const YEAR_DEGREES = 360;
export const YEAR_STEP_DEG = YEAR_DEGREES / YEAR_KEYFRAMES;
/** Auto-play turns one year in this many seconds: slow enough to be calm (design 59, YS2). */
export const YEAR_PLAY_SECONDS = 36;
/** The saved clip: this long, at this frame rate. */
export const YEAR_CLIP_SECONDS = 12;
export const YEAR_CLIP_FPS = 30;

export type SeasonName = 'Spring' | 'Summer' | 'Autumn' | 'Winter';

/** What the dial needs to know about a ring's year. */
export interface YearInfo {
  /** Length of the year in game seconds. */
  readonly periodS: number;
  /** Length of a day in game seconds (0 if the ring has no day). */
  readonly dayS: number;
  /** Whole days in a year, at least 1. */
  readonly days: number;
}

export function wrapDeg(deg: number): number {
  if (!Number.isFinite(deg)) return 0;
  const r = deg % YEAR_DEGREES;
  const w = r < 0 ? r + YEAR_DEGREES : r;
  return w >= YEAR_DEGREES ? 0 : w;
}

export function wrapTurns(t: number): number {
  if (!Number.isFinite(t)) return 0;
  const r = t - Math.floor(t);
  return r >= 1 ? 0 : r;
}

export function yearInfo(periodS: number, dayS: number): YearInfo {
  const period = Number.isFinite(periodS) && periodS > 0 ? periodS : 86_400;
  const day = Number.isFinite(dayS) && dayS > 0 ? dayS : 0;
  const days = day > 0 ? Math.max(1, Math.round(period / day)) : 1;
  return { periodS: period, dayS: day, days };
}

/**
 * The season at a phase of the year, in turns. Phase 0 is the middle of spring, 0.25 the
 * height of summer, 0.75 the depth of winter (worldgen `SeasonForcing.phaseQ16`).
 */
export function seasonNameOf(phaseTurns: number): SeasonName {
  const q = Math.floor(wrapTurns(wrapTurns(phaseTurns) + 0.125) * 4);
  return (['Spring', 'Summer', 'Autumn', 'Winter'] as const)[q] ?? 'Spring';
}

/** "Early summer", "Midwinter", "Late autumn". */
export function seasonPartOf(phaseTurns: number): string {
  const inSeason = wrapTurns(wrapTurns(phaseTurns) + 0.125) * 4;
  const part = inSeason - Math.floor(inSeason);
  const name = seasonNameOf(phaseTurns).toLowerCase();
  if (part < 1 / 3) return `Early ${name}`;
  if (part < 2 / 3) return `Mid${name}`;
  return `Late ${name}`;
}

/** The date line under the dial, such as "Early summer, day 3 of 7". */
export function yearDateLabel(info: YearInfo, phaseTurns: number): string {
  const part = seasonPartOf(phaseTurns);
  if (info.days < 2) return part;
  const day = Math.min(info.days, Math.floor(wrapTurns(phaseTurns) * info.days) + 1);
  return `${part}, day ${day} of ${info.days}`;
}

/** The phase of the year `offsetDeg` past a day whose phase is `todayTurns`. */
export function phaseAtOffset(todayTurns: number, offsetDeg: number): number {
  return wrapTurns(todayTurns + wrapDeg(offsetDeg) / YEAR_DEGREES);
}

/** The game time `offsetDeg` of a year after `nowS`. */
export function timeAtOffset(info: YearInfo, nowS: number, offsetDeg: number): number {
  const now = Number.isFinite(nowS) ? nowS : 0;
  return now + (wrapDeg(offsetDeg) / YEAR_DEGREES) * info.periodS;
}

/** The dial offsets of the keyframes: 0, 15, ... 345. */
export function keyframeOffsets(): number[] {
  const out: number[] = [];
  for (let k = 0; k < YEAR_KEYFRAMES; k++) out.push(k * YEAR_STEP_DEG);
  return out;
}

/** Where auto-play has got to after `dtS` more seconds. Reduced motion: it does not move. */
export function stepAutoPlay(offsetDeg: number, dtS: number, reducedMotion: boolean): number {
  if (reducedMotion || !Number.isFinite(dtS) || dtS <= 0) return wrapDeg(offsetDeg);
  // A long frame (a hidden tab coming back) must not jump the year.
  const dt = Math.min(dtS, 0.1);
  return wrapDeg(offsetDeg + (YEAR_DEGREES / YEAR_PLAY_SECONDS) * dt);
}

/** With reduced motion the dial snaps to the nearest keyframe: no fade between two. */
export function snapForReducedMotion(offsetDeg: number): number {
  return wrapDeg(Math.round(wrapDeg(offsetDeg) / YEAR_STEP_DEG) * YEAR_STEP_DEG);
}

/** The dial offset of frame `i` of a clip of `frames` frames: one whole year, start to start. */
export function clipFrameOffset(i: number, frames: number): number {
  const n = Math.max(1, Math.floor(frames));
  return wrapDeg((Math.max(0, i) / n) * YEAR_DEGREES);
}

const SEASON_LOOK_NAME = 'season-look';

function hasOptOut(tokens: readonly string[], name: string): boolean {
  return tokens.includes(`no-${name}`) || tokens.includes(`-${name}`);
}

/**
 * Returns false when `season-look` is turned off via `?flags=no-season-look` / `-season-look`,
 * an umbrella opt-out (`living-ring`, `render-hifi`) without explicit `season-look`, or a
 * `lowStart` worker-flag resolution that omitted `season-look` (#5717).
 */
export function isSeasonLookPreviewAllowed(
  workerFlags: readonly string[] | undefined,
  addressFlags: readonly string[] | undefined,
): boolean {
  const tokens = Array.isArray(addressFlags) ? addressFlags : [];
  if (hasOptOut(tokens, SEASON_LOOK_NAME)) return false;
  const explicitOn = tokens.includes(SEASON_LOOK_NAME);
  if (!explicitOn && (hasOptOut(tokens, 'living-ring') || hasOptOut(tokens, 'render-hifi'))) {
    return false;
  }
  if (Array.isArray(workerFlags)) {
    return workerFlags.includes(SEASON_LOOK_NAME) || explicitOn;
  }
  return true;
}

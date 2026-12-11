// Finds when a light phase happens at a place, by sampling one local day of the caller's light
// functions. Works for any scheme: it reads only how visible the star is through the day.
import type { RingSpec } from '@arcward/core';
import { clamp, floorMod } from '@arcward/detmath';
import type { VistaLight, VistaPhase, VistaWindow } from './types.ts';

/** Samples per local day. */
const SAMPLES = 240;
/** A day whose star visibility changes by less than this has no dawn, dusk or night to hunt. */
const MIN_SWING = 0.5;
const EDGE = 0.05;
const MAX_HALF_FRACTION = 0.05;
/** A window is never shorter than this many game seconds (or 2% of the day). */
const MIN_WINDOW_S = 90;

const curve = new Float64Array(SAMPLES);

function unit(x: number): number {
  const f = floorMod(x, 1);
  return f >= 0 && f < 1 ? f : 0;
}

/** Whether day fraction `f` lies in the window `[start, end]`, which may wrap past midnight. */
export function fractionInWindow(f: number, start: number, end: number): boolean {
  if (!Number.isFinite(f)) return false;
  const eps = 1e-9;
  const span = unit(end - start);
  const offset = unit(f - start);
  return offset <= span + eps || offset >= 1 - eps;
}

/** Longest circular run of samples passing `test`; `[first index, length]`, or null if none. */
function longestRun(test: (v: number) => boolean): [number, number] | null {
  let bestStart = -1;
  let bestLen = 0;
  let all = true;
  for (let k = 0; k < SAMPLES; k++) {
    if (!test(curve[k] as number)) {
      all = false;
      break;
    }
  }
  if (all) return [0, SAMPLES];
  for (let k = 0; k < SAMPLES; k++) {
    const prev = curve[(k + SAMPLES - 1) % SAMPLES] as number;
    if (!test(curve[k] as number) || test(prev)) continue;
    let len = 1;
    while (len < SAMPLES && test(curve[(k + len) % SAMPLES] as number)) len++;
    if (len > bestLen) {
      bestLen = len;
      bestStart = k;
    }
  }
  return bestLen > 0 ? [bestStart, bestLen] : null;
}

/** Centre and half-width (day fractions) of the `phase` at this place, or null if it never comes. */
function phaseSpan(phase: VistaPhase, minHalf: number): [number, number] | null {
  let vMin = Number.POSITIVE_INFINITY;
  let vMax = Number.NEGATIVE_INFINITY;
  for (let k = 0; k < SAMPLES; k++) {
    const v = curve[k] as number;
    if (v < vMin) vMin = v;
    if (v > vMax) vMax = v;
  }
  const flat = vMax - vMin < MIN_SWING;
  if (phase === 'noon') {
    // Midday exists under any light: where nothing changes it is simply the middle of the day.
    if (flat) return [0.5, 0.04];
    const run = longestRun((v) => v >= vMax - EDGE);
    if (!run) return [0.5, 0.04];
    const half = clamp(run[1] / (2 * SAMPLES), 0.01, 0.04);
    return [unit((run[0] + (run[1] - 1) / 2) / SAMPLES), half];
  }
  if (flat) return null;
  if (phase === 'dark') {
    const run = longestRun((v) => v <= vMin + EDGE);
    if (!run) return null;
    const half = clamp(run[1] / (2 * SAMPLES), 0.01, 0.06);
    return [unit((run[0] + (run[1] - 1) / 2) / SAMPLES), half];
  }
  const mid = (vMin + vMax) / 2;
  const rising = phase === 'rising';
  for (let k = 0; k < SAMPLES; k++) {
    const a = curve[k] as number;
    const b = curve[(k + 1) % SAMPLES] as number;
    const crosses = rising ? a < mid && b >= mid : a >= mid && b < mid;
    if (!crosses) continue;
    const centre = (k + (mid - a) / (b - a)) / SAMPLES;
    // How far the change itself reaches either side of its midpoint.
    let before = 0;
    while (before < SAMPLES / 2) {
      const v = curve[(k - before + SAMPLES) % SAMPLES] as number;
      if (rising ? v <= vMin + EDGE : v >= vMax - EDGE) break;
      before++;
    }
    let after = 0;
    while (after < SAMPLES / 2) {
      const v = curve[(k + 1 + after) % SAMPLES] as number;
      if (rising ? v >= vMax - EDGE : v <= vMin + EDGE) break;
      after++;
    }
    const natural = (Math.max(before, after) + 0.5) / SAMPLES;
    return [unit(centre), clamp(natural, minHalf, Math.max(minHalf, MAX_HALF_FRACTION))];
  }
  return null;
}

/**
 * The window in which `phase` holds at `(absS, u)`, or null when it never does there (a place
 * whose light never changes has no dawn). `'noon'` always has a window.
 */
export function vistaWindow(
  spec: RingSpec,
  light: VistaLight,
  phase: VistaPhase,
  absS: number,
  u: number,
): VistaWindow | null {
  const rawDay = light.dayLengthS(spec);
  const dayLengthS = Number.isFinite(rawDay) && rawDay > 0 ? rawDay : 0;
  if (dayLengthS === 0) {
    // No day at all: the hunt can only ask for "any time", which is the noon template.
    if (phase !== 'noon') return null;
    return { phase, startFraction: 0, endFraction: 0, startTimeS: 0, endTimeS: 1, dayLengthS: 0 };
  }
  for (let k = 0; k < SAMPLES; k++) {
    const t = light.timeForDayFraction(spec, absS, k / SAMPLES);
    const v = light.lightAt(spec, absS, u, t).sunVisible;
    curve[k] = Number.isFinite(v) ? clamp(v, 0, 1) : 0;
  }
  const minHalf = clamp(Math.max(0.01, MIN_WINDOW_S / (2 * dayLengthS)), 0.01, MAX_HALF_FRACTION);
  const span = phaseSpan(phase, minHalf);
  if (!span) return null;
  const [centre, half] = span;
  const startFraction = unit(centre - half);
  const endFraction = unit(centre + half);
  const startRaw = light.timeForDayFraction(spec, absS, startFraction);
  const startTimeS = Number.isFinite(startRaw) ? startRaw : 0;
  return {
    phase,
    startFraction,
    endFraction,
    startTimeS,
    endTimeS: startTimeS + 2 * half * dayLengthS,
    dayLengthS,
  };
}

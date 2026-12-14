// Eclipse and first light: when the star goes dark at a place, and when it comes back (#4904).
// Reads `lightAt` from `@arcward/light` and nothing else about how a ring is lit.
//
// The light at one place repeats every local day. So one day is searched properly (48 samples,
// then a bisection per crossing) and each later day is predicted from it and confirmed with two
// samples per crossing. A day that does not confirm is searched properly again.
import { absS, type RingPos, type RingSpec } from '@arcward/core';
import { createLightSample, dayLengthS, lightAtInto } from '@arcward/light';
import { type Crossing, gridFloor, levelCrossings } from './search.ts';
import type { UpcomingEvent, UpcomingProvider, UpcomingQuery } from './types.ts';

/** The star counts as eclipsed while less than half of it shows. */
export const ECLIPSE_BELOW = 0.5;
/** First light begins when this much of the star shows again... */
export const FIRST_LIGHT_FROM = 0.02;
/** ...and is over when this much does. */
export const FIRST_LIGHT_TO = 0.98;

const COARSE_PER_DAY = 48;
const LEVELS = [ECLIPSE_BELOW, FIRST_LIGHT_FROM, FIRST_LIGHT_TO] as const;
const scratch = createLightSample();

export interface LightScan {
  /** Crossings per level in `LEVELS`, each sorted by time. */
  readonly byLevel: readonly Crossing[][];
  readonly kind: RingSpec['light']['kind'];
  readonly dayS: number;
}

export function scanLight(query: UpcomingQuery): LightScan | null {
  const cached = query.shared.get('light');
  if (cached !== undefined) return cached as LightScan | null;
  const spec = query.ctx.ring.spec;
  const dayS = dayLengthS(spec);
  let scan: LightScan | null = null;
  if (Number.isFinite(dayS) && dayS > 0) {
    const s = absS(query.place);
    const u = query.place.u;
    const f = (t: number): number => lightAtInto(spec, s, u, t, scratch).sunVisible;
    const stepS = dayS / COARSE_PER_DAY;
    const tolS = Math.max(1e-3, dayS * 1e-7);
    const confirmS = tolS * 4;
    // One day back, so an eclipse already under way has its real start; and no further forward
    // than the per-kind limit needs (one eclipse and one first light per day).
    const startS = gridFloor(query.fromS - dayS, stepS);
    const endS = Math.min(query.toS + dayS, query.fromS + (query.maxPerKind + 1) * dayS);
    const byLevel: Crossing[][] = LEVELS.map(() => []);
    let base = startS;
    while (base < endS) {
      const day: Crossing[][] = LEVELS.map((level) =>
        levelCrossings(f, base, stepS, COARSE_PER_DAY, level, tolS),
      );
      for (let l = 0; l < LEVELS.length; l++) byLevel[l]?.push(...(day[l] ?? []));
      let k = 1;
      for (; base + k * dayS < endS; k++) {
        const shift = k * dayS;
        let repeats = true;
        for (let l = 0; l < LEVELS.length && repeats; l++) {
          const level = LEVELS[l] as number;
          for (const c of day[l] ?? []) {
            const before = f(c.t + shift - confirmS) >= level;
            const after = f(c.t + shift + confirmS) >= level;
            if (before === c.rising || after !== c.rising) {
              repeats = false;
              break;
            }
          }
        }
        if (!repeats) break;
        for (let l = 0; l < LEVELS.length; l++) {
          for (const c of day[l] ?? []) byLevel[l]?.push({ t: c.t + shift, rising: c.rising });
        }
      }
      base += k * dayS;
    }
    scan = { byLevel, kind: spec.light.kind, dayS };
  }
  query.shared.set('light', scan);
  return scan;
}

function wherePos(place: RingPos): RingPos {
  return { ts0: place.ts0, s: place.s, u: place.u, h: place.h };
}

/**
 * Dark spells: from the moment half the star is covered to the moment half shows again.
 * Failing artificial light flickers, so two dark spells less than a sixteenth of a day apart are
 * one eclipse, and a dip shorter than a thirty-second of a day is not an eclipse at all.
 */
export const eclipseProvider: UpcomingProvider = (query) => {
  const scan = scanLight(query);
  if (!scan) return [];
  const spec = query.ctx.ring.spec;
  const s = absS(query.place);
  const joinS = scan.dayS / 16;
  const minS = scan.dayS / 32;
  const spans: { startS: number; endS: number }[] = [];
  const crossings = scan.byLevel[0] ?? [];
  for (let i = 0; i + 1 < crossings.length; i++) {
    const fall = crossings[i] as Crossing;
    const rise = crossings[i + 1] as Crossing;
    if (fall.rising || !rise.rising) continue;
    const last = spans[spans.length - 1];
    if (last && fall.t - last.endS < joinS) last.endS = rise.t;
    else spans.push({ startS: fall.t, endS: rise.t });
  }
  const events: UpcomingEvent[] = [];
  for (const span of spans) {
    if (events.length >= query.maxPerKind) break;
    if (span.endS - span.startS < minS) continue;
    if (span.endS <= query.fromS || span.startS >= query.toS) continue;
    const mid = span.startS + (span.endS - span.startS) * 0.5;
    const darkest = lightAtInto(spec, s, query.place.u, mid, scratch).sunVisible;
    events.push({
      kind: 'eclipse',
      startS: span.startS,
      endS: span.endS,
      strength: Math.min(1, Math.max(0, 1 - darkest)),
      where: wherePos(query.place),
      detail: scan.kind,
    });
  }
  return events;
};

/** The star coming back: from its first sliver to nearly all of it. One per return. */
export const firstLightProvider: UpcomingProvider = (query) => {
  const scan = scanLight(query);
  if (!scan) return [];
  const starts = (scan.byLevel[1] ?? []).filter((c) => c.rising);
  const ends = (scan.byLevel[2] ?? []).filter((c) => c.rising);
  const events: UpcomingEvent[] = [];
  let e = 0;
  let lastEndS = Number.NEGATIVE_INFINITY;
  for (const start of starts) {
    if (events.length >= query.maxPerKind) break;
    // A flicker back through the first sliver during the same return is not a second dawn.
    if (start.t < lastEndS) continue;
    while (e < ends.length && (ends[e] as Crossing).t < start.t) e++;
    const end = ends[e];
    if (!end) break;
    lastEndS = end.t;
    if (end.t <= query.fromS || start.t >= query.toS) continue;
    events.push({
      kind: 'first-light',
      startS: start.t,
      endS: end.t,
      strength: 1,
      where: wherePos(query.place),
      detail: scan.kind,
    });
  }
  return events;
};

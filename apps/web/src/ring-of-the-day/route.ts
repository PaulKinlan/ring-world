// `/day/<yyyy-mm-dd>` and `/day/today` (task web-ring-of-the-day, design 51).
//
// A day link opens that day's ring at the ring's normal address, `/r/<name>?class=...`,
// with the day kept as a marker in the fragment (`#day=2026-12-11`). The fragment is the
// one part of the link the page's address bar sync carries through untouched; the query
// cannot hold it, because `day` there already means the length of the ring's day.
//
// Small and free of DOM use: the flag file runs it before the page boots.

import { dayNumber, dayOf, formatAddress, ringOfTheDay } from '@arcward/address';

export const RING_OF_THE_DAY_FLAG = 'ring-of-the-day';

/** Name of the marker in the fragment. */
export const DAY_MARKER = 'day';

/** Why a day link was answered with today's ring instead of the day it asked for. */
export type DayRefusal = 'future' | 'not-a-date';

export interface DayArrival {
  /** The day whose ring is being opened. */
  readonly date: string;
  /** What the link asked for, when that was refused (a future date, or not a date). */
  readonly asked?: string;
  readonly refused?: DayRefusal;
  /** Where the page goes: the ring's normal address with the marker. */
  readonly pathname: string;
  readonly search: string;
  readonly hash: string;
}

export interface LocationParts {
  readonly pathname: string;
  readonly search: string;
  readonly hash: string;
}

const DAY_PATH = /^\/day(?:\/([^/]*))?\/?$/;

function decode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/** The fragment with its `day` marker set, keeping anything else that was there. */
export function withDayMarker(hash: string, date: string): string {
  const raw = typeof hash === 'string' ? hash.replace(/^#/, '') : '';
  const kept = raw
    .split('&')
    .filter((part) => part !== '' && part !== DAY_MARKER && !part.startsWith(`${DAY_MARKER}=`));
  return `#${[...kept, `${DAY_MARKER}=${date}`].join('&')}`;
}

/** The date in the fragment's `day` marker, when it is a real date. */
export function readDayMarker(hash: string): string | undefined {
  const raw = typeof hash === 'string' ? hash.replace(/^#/, '') : '';
  for (const part of raw.split('&')) {
    if (!part.startsWith(`${DAY_MARKER}=`)) continue;
    const date = part.slice(DAY_MARKER.length + 1);
    return dayNumber(date) === undefined ? undefined : date;
  }
  return undefined;
}

/**
 * Where a `/day/...` link leads, or `undefined` when the path is not a day link.
 *
 * `today`, an empty day and anything refused resolve against `nowMs` in UTC, so a link
 * opened at 23:59:59 UTC and one opened a second later lead to different rings. A date
 * after today is refused: tomorrow's ring is not shown early. Query parameters of the
 * link that the ring's address does not set itself (`flags`, `q`, `telemetry`, ...) are
 * carried over.
 */
export function resolveDayRoute(loc: LocationParts, nowMs: number): DayArrival | undefined {
  const m = DAY_PATH.exec(typeof loc?.pathname === 'string' ? loc.pathname : '');
  if (!m) return undefined;
  const asked = decode(m[1] ?? '')
    .trim()
    .toLowerCase();
  const today = dayOf(nowMs);
  let date = today;
  let refused: DayRefusal | undefined;
  if (asked !== '' && asked !== 'today') {
    const n = dayNumber(asked);
    if (n === undefined) refused = 'not-a-date';
    else if (n > (dayNumber(today) as number)) refused = 'future';
    else date = asked;
  }
  const daily = ringOfTheDay(date);
  const target = new URL(formatAddress(daily.address), 'https://arcward.invalid');
  const linkParams = new URLSearchParams(typeof loc.search === 'string' ? loc.search : '');
  for (const [k, v] of linkParams) {
    if (!target.searchParams.has(k)) target.searchParams.append(k, v);
  }
  // Flags are a comma list that reads better unescaped, as the rest of the page writes it.
  const search = target.search.replace(/%2C/gi, ',');
  return {
    date,
    ...(refused ? { asked, refused } : {}),
    pathname: target.pathname,
    search,
    hash: withDayMarker(loc.hash, date),
  };
}

/**
 * A link to a day: `/day/<date>` plus the parameters a ring link keeps across pages
 * (`flags`, `q`, `telemetry`). While the feature is behind its flag the link has to carry
 * `flags=ring-of-the-day`, or the page that opens would not know what `/day/` means.
 */
export function dayHref(date: string, currentSearch: string): string {
  const cur = new URLSearchParams(typeof currentSearch === 'string' ? currentSearch : '');
  const out: string[] = [];
  for (const key of ['flags', 'q', 'telemetry']) {
    const v = cur.get(key);
    if (v !== null && v !== '') out.push(`${key}=${encodeURIComponent(v).replace(/%2C/gi, ',')}`);
  }
  return `/day/${date}${out.length > 0 ? `?${out.join('&')}` : ''}`;
}

/**
 * The day the open page is showing as a ring of the day: the marker's date, but only while
 * the page is still on that day's ring (the player may have moved to another ring since).
 */
export function markedDay(hash: string, ringName: string): string | undefined {
  const date = readDayMarker(hash);
  if (date === undefined) return undefined;
  return ringOfTheDay(date).ring === ringName ? date : undefined;
}

let arrival: DayArrival | undefined;

/** The day link this page was opened with, if any; set by the flag before boot. */
export function lastDayArrival(): DayArrival | undefined {
  return arrival;
}

export function rememberDayArrival(a: DayArrival | undefined): void {
  arrival = a;
}

// Watched places, kept in this browser per ring (task web-upcoming-panel, #4905). Registered in
// `save-registry/stores.ts` as `upcoming-watch`.
import type { RingPos } from '@arcward/core';
import type { WatchedPlace, WatchSource } from './model.ts';

export const UPCOMING_WATCH_PREFIX = 'arcward.upcoming.watch.v1:';
export const MAX_WATCHED_PLACES = 8;
export const MAX_PLACE_NAME_LEN = 48;

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const SOURCES: readonly WatchSource[] = ['cairn', 'pin', 'landmark', 'spot'];

export function watchStorageKey(ringKey: string): string {
  return `${UPCOMING_WATCH_PREFIX}${ringKey}`;
}

/** A name safe to show and store: one line, no control characters, at most 48 characters. */
export function sanitizePlaceName(raw: unknown, fallback = 'Watched place'): string {
  if (typeof raw !== 'string') return fallback;
  let oneLine = '';
  for (const ch of raw) {
    const code = ch.codePointAt(0) ?? 0;
    const control = code < 0x20 || code === 0x7f || code === 0x2028 || code === 0x2029;
    oneLine += control ? ' ' : ch;
  }
  const clean = oneLine.replace(/\s+/g, ' ').trim().slice(0, MAX_PLACE_NAME_LEN).trim();
  return clean || fallback;
}

function parsePos(raw: unknown): RingPos | null {
  if (!raw || typeof raw !== 'object') return null;
  const { ts0, s, u, h } = raw as Record<string, unknown>;
  if (
    typeof ts0 !== 'number' ||
    typeof s !== 'number' ||
    typeof u !== 'number' ||
    typeof h !== 'number' ||
    !Number.isFinite(ts0) ||
    !Number.isFinite(s) ||
    !Number.isFinite(u) ||
    !Number.isFinite(h)
  ) {
    return null;
  }
  return { ts0, s, u, h };
}

function parsePlace(raw: unknown): WatchedPlace | null {
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as Record<string, unknown>;
  const id = typeof rec.id === 'string' ? rec.id.slice(0, 96) : '';
  const pos = parsePos(rec.pos);
  const source = SOURCES.find((s) => s === rec.source);
  if (!id || !pos || !source) return null;
  return { id, name: sanitizePlaceName(rec.name), source, pos };
}

function defaultStorage(): StorageLike | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/** The watched places for a ring: `[]` when there are none or storage is blocked or corrupt. */
export function loadWatched(
  ringKey: string,
  storage: StorageLike | null = defaultStorage(),
): WatchedPlace[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(watchStorageKey(ringKey));
    if (!raw || raw.length > 32_768) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: WatchedPlace[] = [];
    const seen = new Set<string>();
    for (const item of parsed) {
      const place = parsePlace(item);
      if (!place || seen.has(place.id)) continue;
      seen.add(place.id);
      out.push(place);
      if (out.length >= MAX_WATCHED_PLACES) break;
    }
    return out;
  } catch {
    return [];
  }
}

export type UpcomingViewMode = 'calendar' | 'compact';

export interface UpcomingViewPrefs {
  readonly view: UpcomingViewMode;
  readonly calendarEnabled: boolean;
  readonly placeFilter: string;
}

export const DEFAULT_UPCOMING_PREFS: UpcomingViewPrefs = {
  view: 'calendar',
  calendarEnabled: true,
  placeFilter: 'all',
};

/** Loads UI view preference (`arcward.upcoming.watch.v1:prefs:v1`), defaulting cleanly. */
export function loadUpcomingPrefs(
  storage: StorageLike | null = defaultStorage(),
): UpcomingViewPrefs {
  if (!storage) return DEFAULT_UPCOMING_PREFS;
  try {
    const raw = storage.getItem(`${UPCOMING_WATCH_PREFIX}prefs:v1`);
    if (!raw || raw.length > 1024) return DEFAULT_UPCOMING_PREFS;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return DEFAULT_UPCOMING_PREFS;
    const calendarEnabled = parsed.calendarEnabled !== false;
    const view: UpcomingViewMode =
      !calendarEnabled || parsed.view === 'compact' ? 'compact' : 'calendar';
    const placeFilter =
      typeof parsed.placeFilter === 'string' && parsed.placeFilter.length > 0
        ? parsed.placeFilter.slice(0, 96)
        : 'all';
    return { view, calendarEnabled, placeFilter };
  } catch {
    return DEFAULT_UPCOMING_PREFS;
  }
}

/** Saves UI view preference ONLY on explicit toggle. False if storage refuses. */
export function saveUpcomingPrefs(
  prefs: UpcomingViewPrefs,
  storage: StorageLike | null = defaultStorage(),
): boolean {
  if (!storage) return false;
  try {
    storage.setItem(`${UPCOMING_WATCH_PREFIX}prefs:v1`, JSON.stringify(prefs));
    return true;
  } catch {
    return false;
  }
}

/** Saves the list (at most eight). False when storage refused. */
export function saveWatched(
  ringKey: string,
  places: readonly WatchedPlace[],
  storage: StorageLike | null = defaultStorage(),
): boolean {
  if (!storage) return false;
  try {
    const rows = places.slice(0, MAX_WATCHED_PLACES).map((p) => ({
      id: p.id,
      name: sanitizePlaceName(p.name),
      source: p.source,
      pos: { ts0: p.pos.ts0, s: p.pos.s, u: p.pos.u, h: p.pos.h },
    }));
    storage.setItem(watchStorageKey(ringKey), JSON.stringify(rows));
    return true;
  } catch {
    return false;
  }
}

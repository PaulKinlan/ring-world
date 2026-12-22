// The day thread's one saved record: when this browser was last here, and the last fire and grove its player left, on any ring. Runs before boot (`flags/day-thread.ts`), so it stays small and imports nothing heavy.
import type { MarkPos } from './marks.ts';

/** Registered in `save-registry/stores.ts` as `day-thread`. */
export const DAY_THREAD_STORAGE_KEY = 'arcward.day-thread.v1';

const DAY_MS = 86_400_000;
/** How long a burnt-out fire still counts as home. */
export const COLD_FIRE_HOME_MS = 7 * DAY_MS;
const MAX_RECORD_CHARS = 4096;
const SOLO_PATH = /^\/r\/[a-z0-9-]+(?:\/[^?#\s]*)?(?:\?[^#\s]*)?$/;
const PLAIN_WORDS = /^[A-Za-z][A-Za-z ,'-]{0,59}$/;

interface PlaceMark {
  readonly ringKey: string;
  readonly id: string;
  readonly pos: MarkPos;
  /** Root-relative address of where the player stood, without flags. */
  readonly path: string;
  readonly markedMs: number;
}
export interface FireMark extends PlaceMark {
  readonly endsMs: number;
}
export interface GroveMark extends PlaceMark {
  readonly plant: string;
  readonly plantedMs: number;
  readonly trouble: string;
}

export interface DayThreadRecord {
  readonly lastSeenMs: number;
  readonly lastOfferMs: number;
  readonly fire?: FireMark;
  readonly grove?: GroveMark;
}

export type RecordStorage = Pick<Storage, 'getItem' | 'setItem'>;

export const EMPTY_RECORD: DayThreadRecord = { lastSeenMs: 0, lastOfferMs: 0 };

export function browserStorage(): RecordStorage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function asObject(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
}

const time = (raw: unknown): number =>
  typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw : 0;

function parsePlace(raw: Record<string, unknown>): PlaceMark | undefined {
  const { ringKey, id, path } = raw;
  const pos = asObject(raw.pos);
  const markedMs = time(raw.markedMs);
  if (typeof ringKey !== 'string' || typeof id !== 'string' || typeof path !== 'string') {
    return undefined;
  }
  if (!SOLO_PATH.test(path) || !markedMs) return undefined;
  const { ts0, s, u, h } = pos;
  if (![ts0, s, u, h].every((n) => typeof n === 'number' && Number.isFinite(n))) return undefined;
  return { ringKey, id, path, markedMs, pos: { ts0, s, u, h } as MarkPos };
}

/** Reads the record. A missing, damaged or tampered part is left out, never thrown. */
export function loadRecord(storage: RecordStorage | null = browserStorage()): DayThreadRecord {
  let raw: Record<string, unknown>;
  try {
    const text = storage?.getItem(DAY_THREAD_STORAGE_KEY);
    if (!text || text.length > MAX_RECORD_CHARS) return EMPTY_RECORD;
    raw = asObject(JSON.parse(text));
  } catch {
    return EMPTY_RECORD;
  }
  const rawFire = asObject(raw.fire);
  const rawGrove = asObject(raw.grove);
  const fire = parsePlace(rawFire);
  const grove = parsePlace(rawGrove);
  const endsMs = time(rawFire.endsMs);
  const plantedMs = time(rawGrove.plantedMs);
  const { plant, trouble } = rawGrove;
  return {
    lastSeenMs: time(raw.lastSeenMs),
    lastOfferMs: time(raw.lastOfferMs),
    ...(fire && endsMs ? { fire: { ...fire, endsMs } } : {}),
    ...(grove && plantedMs && typeof plant === 'string' && PLAIN_WORDS.test(plant)
      ? {
          grove: {
            ...grove,
            plantedMs,
            plant,
            trouble: typeof trouble === 'string' && PLAIN_WORDS.test(trouble) ? trouble : '',
          },
        }
      : {}),
  };
}

export function saveRecord(
  record: DayThreadRecord,
  storage: RecordStorage | null = browserStorage(),
): void {
  try {
    storage?.setItem(DAY_THREAD_STORAGE_KEY, JSON.stringify({ v: 1, ...record }));
  } catch {
    // Storage full or blocked: this visit still works, the next one starts fresh.
  }
}

/** The place a returning player goes home to: their latest mark that still means something. */
export function homeMark(record: DayThreadRecord, nowMs: number): FireMark | GroveMark | undefined {
  const fire =
    record.fire && nowMs < record.fire.endsMs + COLD_FIRE_HOME_MS ? record.fire : undefined;
  const { grove } = record;
  if (!fire || !grove) return fire ?? grove;
  return fire.markedMs >= grove.markedMs ? fire : grove;
}

/** `path` with the page's own switches (`flags`, `q`, `telemetry`) carried over from `search`. */
export function withPageSwitches(path: string, search: string): string {
  const from = new URLSearchParams(search);
  const kept = ['flags', 'q', 'telemetry']
    .filter((key) => from.get(key))
    .map((key) => `${key}=${encodeURIComponent(from.get(key) ?? '').replace(/%2C/gi, ',')}`);
  if (kept.length === 0) return path;
  return `${path}${path.includes('?') ? '&' : '?'}${kept.join('&')}`;
}

const PAGE_SWITCHES: ReadonlySet<string> = new Set(['flags', 'q', 'telemetry']);

/** Where the front page leads for a returning player, or undefined to open a new ring. */
export function homeFromFrontPage(
  pathname: string,
  search: string,
  record: DayThreadRecord,
  nowMs: number,
): string | undefined {
  if (pathname !== '/' && pathname !== '') return undefined;
  // `/?class=great` asks for a particular kind of new ring.
  for (const key of new URLSearchParams(search).keys()) {
    if (!PAGE_SWITCHES.has(key)) return undefined;
  }
  const home = homeMark(record, nowMs);
  return home && withPageSwitches(home.path, search);
}

let arrivedHome = false;

/** True when this page load took a returning player home, so it needs no first-steps guide. */
export const cameHome = (): boolean => arrivedHome;
export function setCameHome(value: boolean): void {
  arrivedHome = value;
}

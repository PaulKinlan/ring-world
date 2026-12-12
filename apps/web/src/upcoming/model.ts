// The "Upcoming" list (task web-upcoming-panel, #4905, design 46): turns what the sim's search
// finds into lines of text with times on the player's own clock. Pure: no DOM, no storage.
import type { LightKind, MigrationPassing, RingPos } from '@arcward/core';
import { spectacleLabel } from '@arcward/light';
import type { UpcomingEvent, UpcomingKind } from '@arcward/sim';

export const RING_ALERTS_FLAG = 'ring-alerts';
/** The most lines the panel shows. */
export const MAX_UPCOMING_LINES = 10;

/** Where a watched place came from. */
export type WatchSource = 'cairn' | 'pin' | 'landmark' | 'spot';

export interface WatchedPlace {
  readonly id: string;
  readonly name: string;
  readonly source: WatchSource;
  readonly pos: RingPos;
}

/**
 * How the game clock relates to the clock on the wall right now. Game time runs at `rate` game
 * seconds per real second (1 normally, 0 when paused, more when time is sped up).
 */
export interface GameClock {
  readonly nowMs: number;
  readonly nowGameS: number;
  readonly rate: number;
}

export interface WhenFormat {
  readonly locale?: string | undefined;
  readonly timeZone?: string | undefined;
}

export interface UpcomingLine {
  /** Stable for one event at one place: `<placeId>|<kind>`. */
  readonly key: string;
  readonly placeId: string;
  readonly placeName: string;
  readonly kind: UpcomingKind;
  /** The search's own detail for the event: the season's name, the kind of storm. */
  readonly detail: string;
  /** Where the watched place came from. */
  readonly source: WatchSource;
  /** "Eclipse over Ridge cairn". */
  readonly text: string;
  /** "now, until 14:32", "in 10 min · 14:05", "tomorrow 09:10". */
  readonly when: string;
  readonly inProgress: boolean;
  /** Real start, ms since 1970, or null when the game clock is paused. */
  readonly startMs: number | null;
  readonly pos: RingPos;
  /** True for something that happens everywhere at once (a season turn): no waypoint to set. */
  readonly ringWide: boolean;
}

/** The real time a game time falls at, or null if the clock is paused and it is in the future. */
export function wallMsFor(gameS: number, clock: GameClock): number | null {
  const ahead = gameS - clock.nowGameS;
  if (!Number.isFinite(ahead) || !Number.isFinite(clock.nowMs)) return null;
  if (ahead <= 0) return clock.nowMs + ahead * 1000;
  if (!(clock.rate > 0) || !Number.isFinite(clock.rate)) return null;
  const ms = clock.nowMs + (ahead / clock.rate) * 1000;
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Game seconds per real second, from two readings of both clocks. Anything that is not a
 * steady clock (a jump to another time of day, a reading from another ring) keeps `fallback`.
 */
export function measureRate(
  a: { readonly ms: number; readonly gameS: number },
  b: { readonly ms: number; readonly gameS: number },
  fallback = 1,
): number {
  const dMs = b.ms - a.ms;
  const dGame = b.gameS - a.gameS;
  if (!(dMs >= 200) || !Number.isFinite(dGame)) return fallback;
  const rate = (dGame * 1000) / dMs;
  if (!(rate >= 0) || rate > 100_000) return fallback;
  if (rate < 0.001) return 0;
  // A frame or two of jitter either side of real time is real time.
  return Math.abs(rate - 1) < 0.08 ? 1 : rate;
}

const SEASON_TITLES: Readonly<Record<string, string>> = {
  'spring-bloom': 'Spring bloom begins',
  'summer-peak': 'Summer peak begins',
  'autumn-drift': 'Autumn drift begins',
  'winter-refuge': 'Winter refuge begins',
};

const STORM_TITLES: Readonly<Record<string, string>> = {
  rain: 'Heavy rain',
  snow: 'Heavy snow',
  dust: 'Dust storm',
};

/** "Eclipse over", "First light at": what happens, ready for the place's name. */
export function eventTitle(event: UpcomingEvent, lightKind: LightKind): string {
  switch (event.kind) {
    case 'eclipse':
      return `${spectacleLabel('eclipse', lightKind)} ${lightKind === 'squares' ? 'over' : 'at'}`;
    case 'first-light':
      return 'First light at';
    case 'season-turn':
      return `${SEASON_TITLES[event.detail] ?? 'The season turns'} at`;
    case 'storm':
      return `${STORM_TITLES[event.detail] ?? 'Storm'} over`;
    case 'migration':
      return 'The migration reaches';
    default:
      return 'Something happens at';
  }
}

function dayNumber(ms: number, fmt: WhenFormat): number {
  // Whole days since 1970 on the player's calendar: en-CA gives yyyy-mm-dd in any time zone.
  const text = new Intl.DateTimeFormat('en-CA', {
    timeZone: fmt.timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(ms);
  return Math.round(Date.parse(`${text}T00:00:00Z`) / 86_400_000);
}

/** "14:05" today, "tomorrow 09:10", "Sat 09:10" after that: the player's own clock. */
export function formatLocalClock(ms: number, nowMs: number, fmt: WhenFormat = {}): string {
  const time = new Intl.DateTimeFormat(fmt.locale, {
    timeZone: fmt.timeZone,
    hour: '2-digit',
    minute: '2-digit',
  }).format(ms);
  const days = dayNumber(ms, fmt) - dayNumber(nowMs, fmt);
  if (days === 0) return time;
  if (days === 1) return `tomorrow ${time}`;
  const day = new Intl.DateTimeFormat(fmt.locale, {
    timeZone: fmt.timeZone,
    weekday: 'short',
    ...(days >= 7 ? { day: 'numeric', month: 'short' } : {}),
  }).format(ms);
  return `${day} ${time}`;
}

/** "in 10 min", "in 2 h 5 min", "in 3 days". */
export function formatIn(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 60) return `in ${minutes} min`;
  if (minutes < 24 * 60) {
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    return m === 0 ? `in ${h} h` : `in ${h} h ${m} min`;
  }
  const days = Math.round(minutes / (24 * 60));
  return days === 1 ? 'in 1 day' : `in ${days} days`;
}

/** When an event happens, in words and on the player's clock. */
export function formatWhen(event: UpcomingEvent, clock: GameClock, fmt: WhenFormat = {}): string {
  if (event.startS <= clock.nowGameS) {
    const endMs = event.endS > event.startS ? wallMsFor(event.endS, clock) : null;
    return endMs === null ? 'now' : `now, until ${formatLocalClock(endMs, clock.nowMs, fmt)}`;
  }
  const startMs = wallMsFor(event.startS, clock);
  if (startMs === null) return 'when time runs again';
  const wait = startMs - clock.nowMs;
  const at = formatLocalClock(startMs, clock.nowMs, fmt);
  // Past a day the clock time says it all.
  return wait < 86_400_000 ? `${formatIn(wait)} · ${at}` : at;
}

export interface PlaceEvents {
  readonly place: WatchedPlace;
  readonly events: readonly UpcomingEvent[];
}

/**
 * Up to ten lines, soonest first. For each watched place and each kind only the event under way
 * or the next one is listed: on a ring with a 75 minute day the list would otherwise be nothing
 * but eclipses.
 */
export function buildLines(
  found: readonly PlaceEvents[],
  lightKind: LightKind,
  clock: GameClock,
  fmt: WhenFormat = {},
  max = MAX_UPCOMING_LINES,
): UpcomingLine[] {
  const picked: { place: WatchedPlace; event: UpcomingEvent }[] = [];
  let seasonListed = false;
  for (const { place, events } of found) {
    const seen = new Set<UpcomingKind>();
    for (const event of events) {
      if (seen.has(event.kind)) continue;
      // Over already (a moment that has passed, a spell that has ended).
      if (event.endS <= clock.nowGameS) continue;
      seen.add(event.kind);
      // The season turns for the whole ring at once: one line, not one per place.
      if (event.kind === 'season-turn') {
        if (seasonListed) continue;
        seasonListed = true;
      }
      picked.push({ place, event });
    }
  }
  picked.sort(
    (a, b) =>
      Math.max(a.event.startS, clock.nowGameS) - Math.max(b.event.startS, clock.nowGameS) ||
      a.event.endS - b.event.endS ||
      a.place.name.localeCompare(b.place.name) ||
      a.event.kind.localeCompare(b.event.kind),
  );
  return picked.slice(0, Math.max(0, max)).map(({ place, event }) => ({
    key: `${place.id}|${event.kind}`,
    placeId: place.id,
    placeName: place.name,
    kind: event.kind,
    detail: typeof event.detail === 'string' ? event.detail : '',
    source: place.source,
    ringWide: event.kind === 'season-turn',
    text:
      event.kind === 'season-turn'
        ? `${SEASON_TITLES[event.detail] ?? 'The season turns'} across the ring`
        : `${eventTitle(event, lightKind)} ${place.name}`,
    when: formatWhen(event, clock, fmt),
    inProgress: event.startS <= clock.nowGameS,
    startMs: wallMsFor(event.startS, clock),
    pos: place.pos,
  }));
}

/**
 * The sim worker's migration forecast for a place (#5053) as `UpcomingEvent`s for `buildLines`.
 * What arrives from the worker is checked: a passing with a time that is not a number, or that
 * ends before it starts, is dropped; strength is kept to 0..1. Earliest first.
 */
export function migrationEvents(
  place: WatchedPlace,
  passings: readonly MigrationPassing[] | null | undefined,
): UpcomingEvent[] {
  if (!Array.isArray(passings)) return [];
  const out: UpcomingEvent[] = [];
  for (const p of passings) {
    if (!p || !Number.isFinite(p.startS) || !Number.isFinite(p.endS) || p.endS < p.startS) {
      continue;
    }
    const strength = Number.isFinite(p.strength) ? Math.min(1, Math.max(0, p.strength)) : 0;
    out.push({
      kind: 'migration',
      startS: p.startS,
      endS: p.endS,
      strength,
      where: { ts0: place.pos.ts0, s: place.pos.s, u: place.pos.u, h: place.pos.h },
      detail: typeof p.speciesId === 'string' ? p.speciesId : '',
    });
  }
  return out.sort((a, b) => a.startS - b.startS);
}

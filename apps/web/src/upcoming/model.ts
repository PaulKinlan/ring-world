// The "Upcoming" list & Living Ring Calendar model (#4905, #5990): converts sim search events
// into local-clock entries with duration, strength, confidence/error bounds, and clock state explanations.
// Pure: no DOM, no storage.
import type { LightKind, MigrationPassing, RingPos } from '@arcward/core';
import { spectacleLabel } from '@arcward/light';
import {
  describeForecastKind,
  occurrenceIdFor,
  type UpcomingConfidence,
  type UpcomingEvent,
  type UpcomingKind,
} from '@arcward/sim';

export const RING_ALERTS_FLAG = 'ring-alerts';
/** The most lines the compact list shows. */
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

export type ClockStatus = 'live' | 'sim-rate' | 'paused' | 'preview' | 'unready';

export interface ClockExplanation {
  readonly status: ClockStatus;
  readonly headline: string;
  readonly detail: string;
  readonly wallTimesValid: boolean;
}

export interface UpcomingLine {
  /** Stable for one compact slot at one place: `<placeId>|<kind>`. */
  readonly key: string;
  /** Stable occurrence identity across sliding windows & ring-wide dedup. */
  readonly occurrenceId?: string;
  readonly placeId: string;
  readonly placeName: string;
  readonly kind: UpcomingKind;
  /** The search's own detail for the event: season, precip, species, terminator phase, bloom. */
  readonly detail: string;
  /** Where the watched place came from. */
  readonly source: WatchSource;
  /** "Eclipse over Ridge cairn". */
  readonly text: string;
  /** "now, until 14:32", "in 10 min · 14:05", "tomorrow 09:10". */
  readonly when: string;
  readonly inProgress: boolean;
  /** Real start, ms since 1970, or null when paused / clock unready / invalid mapping. */
  readonly startMs: number | null;
  readonly pos: RingPos;
  /** True for something that happens everywhere at once (a season turn): no waypoint to set. */
  readonly ringWide: boolean;
  readonly confidence?: UpcomingConfidence;
  readonly estimate?: boolean;
  readonly errorBoundS?: number;
}

/** The real time a game time falls at, or null if paused or the time mapping is invalid. */
export function wallMsFor(gameS: number, clock: GameClock): number | null {
  const ahead = gameS - clock.nowGameS;
  if (!Number.isFinite(ahead) || !Number.isFinite(clock.nowMs) || clock.nowMs < 0) return null;
  if (ahead <= 0) {
    if (!Number.isFinite(clock.rate) || clock.rate < 0) return null;
    if (clock.rate === 0) return clock.nowMs + ahead * 1000;
    const ms = clock.nowMs + (ahead / clock.rate) * 1000;
    return Number.isFinite(ms) ? ms : null;
  }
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

/** Explains clearly whether real-world arrival times can be computed and why/why not (#5990). */
export function explainClockState(
  clock: GameClock | null,
  realTime: boolean,
  previewing = false,
): ClockExplanation {
  if (!clock || !Number.isFinite(clock.nowGameS) || !Number.isFinite(clock.nowMs)) {
    return {
      status: 'unready',
      headline: 'Waiting for ring clock',
      detail: 'Real-world arrival times appear once the simulation clock responds.',
      wallTimesValid: false,
    };
  }
  if (realTime && previewing) {
    return {
      status: 'preview',
      headline: 'Previewing another time (ring clock live)',
      detail:
        'You are previewing another sky time; calendar arrival times continue tracking real-world ring time.',
      wallTimesValid: true,
    };
  }
  if (realTime) {
    return {
      status: 'live',
      headline: 'Ring real time active',
      detail: 'Calendar arrival times stay anchored to the real clock across reloads and pauses.',
      wallTimesValid: true,
    };
  }
  if (!(clock.rate > 0) || !Number.isFinite(clock.rate)) {
    return {
      status: 'paused',
      headline: 'Clock paused — real-world times unavailable',
      detail:
        'Simulation time is paused, so upcoming events cannot map to a real-world clock time. Resume simulation or turn on ring-real-time.',
      wallTimesValid: false,
    };
  }
  const speed =
    Math.abs(clock.rate - 1) < 0.08
      ? '1'
      : clock.rate >= 10
        ? String(Math.round(clock.rate))
        : clock.rate.toFixed(1);
  if (Math.abs(clock.rate - 1) >= 0.08) {
    return {
      status: 'sim-rate',
      headline: `Simulation running at ${speed}× speed`,
      detail: `Arrival times follow ${speed}× simulation speed for this session; wall-clock push alerts require ring-real-time.`,
      wallTimesValid: true,
    };
  }
  return {
    status: 'sim-rate',
    headline: 'Session simulation clock (1×)',
    detail:
      'Arrival times hold while this tab runs; turn on ring-real-time for reload-safe push reminders.',
    wallTimesValid: true,
  };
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

const SHADOW_EDGE_TITLES: Readonly<Record<string, string>> = {
  dusk: 'Shadow edge (dusk) at',
  dawn: 'Shadow edge (dawn) at',
};

const FLOWERING_TITLES: Readonly<Record<string, string>> = {
  'full-bloom': 'Flowering peak at',
  'light-bloom': 'Light flowering at',
};

/** "Eclipse over", "First light at": what happens, ready for the place's name. */
export function eventTitle(event: UpcomingEvent, lightKind: LightKind): string {
  switch (event.kind) {
    case 'eclipse':
      return `${spectacleLabel('eclipse', lightKind)} ${lightKind === 'squares' ? 'over' : 'at'}`;
    case 'first-light':
      return 'First light at';
    case 'shadow-edge':
      return SHADOW_EDGE_TITLES[event.detail] ?? 'Shadow edge at';
    case 'season-turn':
      return `${SEASON_TITLES[event.detail] ?? 'The season turns'} at`;
    case 'storm':
      return `${STORM_TITLES[event.detail] ?? 'Storm'} over`;
    case 'migration':
      return 'The migration reaches';
    case 'flowering':
      return FLOWERING_TITLES[event.detail] ?? 'Flowering peak at';
    default:
      return 'Something happens at';
  }
}

/** Local `YYYY-MM-DD` calendar key in the player's own timezone (DST & midnight safe). */
export function localDayKey(ms: number, fmt: WhenFormat = {}): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: fmt.timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(ms);
}

function dayNumber(ms: number, fmt: WhenFormat): number {
  const text = localDayKey(ms, fmt);
  return Math.round(Date.parse(`${text}T00:00:00Z`) / 86_400_000);
}

/** "Today · Fri 11 Dec", "Tomorrow · Sat 12 Dec", "Sun 13 Dec". */
export function localDayLabel(ms: number, nowMs: number, fmt: WhenFormat = {}): string {
  const days = dayNumber(ms, fmt) - dayNumber(nowMs, fmt);
  const datePart = new Intl.DateTimeFormat(fmt.locale, {
    timeZone: fmt.timeZone,
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  }).format(ms);
  if (days === 0) return `Today · ${datePart}`;
  if (days === 1) return `Tomorrow · ${datePart}`;
  if (days === -1) return `Yesterday · ${datePart}`;
  return datePart;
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

/** Human-readable event duration ("Moment", "6 min", "1 h 20 min"). */
export function formatDurationS(durationS: number): string {
  if (!Number.isFinite(durationS) || durationS < 15) return 'Moment';
  const min = Math.max(1, Math.round(durationS / 60));
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}

/** Human-readable forecast horizon ("3 days", "18 h"). */
export function formatHorizonS(horizonS: number): string {
  if (!Number.isFinite(horizonS) || horizonS <= 0) return '3 days';
  const h = Math.round(horizonS / 3_600);
  if (h >= 24 && h % 24 === 0) {
    const d = h / 24;
    return d === 1 ? '1 day' : `${d} days`;
  }
  if (h >= 48) return `${Math.round(h / 24)} days`;
  return `${Math.max(1, h)} h`;
}

/** Human-readable timing uncertainty bound ("±1 s", "±5 s", "±2 min"). */
export function formatErrorBoundS(errorBoundS: number): string {
  if (!Number.isFinite(errorBoundS) || errorBoundS <= 0) return '±1 s';
  if (errorBoundS < 60) return `±${Math.round(errorBoundS)} s`;
  const mins = Math.max(1, Math.round(errorBoundS / 60));
  return `±${mins} min`;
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
 * Up to ten lines, soonest first, for the compact view & push alert pipeline. For each
 * watched place and each kind only the event under way or the next one is listed.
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
      if (event.endS <= clock.nowGameS) continue;
      seen.add(event.kind);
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
  return picked.slice(0, Math.max(0, max)).map(({ place, event }) => {
    const meta = describeForecastKind(event.kind);
    return {
      key: `${place.id}|${event.kind}`,
      occurrenceId: occurrenceIdFor(place.id, event),
      placeId: place.id,
      placeName: place.name,
      kind: event.kind,
      detail: typeof event.detail === 'string' ? event.detail : '',
      source: place.source,
      ringWide: meta.ringWide,
      text:
        event.kind === 'season-turn'
          ? `${SEASON_TITLES[event.detail] ?? 'The season turns'} across the ring`
          : `${eventTitle(event, lightKind)} ${place.name}`,
      when: formatWhen(event, clock, fmt),
      inProgress: event.startS <= clock.nowGameS,
      startMs: wallMsFor(event.startS, clock),
      pos: place.pos,
      confidence: meta.confidence,
      estimate: meta.estimate,
      errorBoundS: meta.errorBoundS,
    };
  });
}

/**
 * The sim worker's migration forecast for a place (#5053) as `UpcomingEvent`s for `buildLines`
 * and `buildCalendar`. Invalid timestamps or intervals are dropped; strength clamped `0..1`.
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

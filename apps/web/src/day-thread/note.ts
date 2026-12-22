// The words of the day thread: what changed since the last visit, and when a fire goes out. Pure: no DOM, no storage.
import type { DayThreadRecord, FireMark, GroveMark } from './record.ts';

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** A gap shorter than this is the same sitting. */
export const AWAY_MS = 4 * HOUR_MS;
/** A cold fire is mentioned for this long. */
const COLD_FIRE_NEWS_MS = 3 * DAY_MS;
/** The days a planted grove reaches each stage (design 56). */
const SAPLING_DAYS = 7;
const GROVE_DAYS = 30;

export type NoteAction =
  | { readonly kind: 'feed' | 'relight' | 'seeds'; readonly label: string }
  | { readonly kind: 'way'; readonly label: string; readonly mark: 'fire' | 'grove' }
  | { readonly kind: 'go'; readonly label: string; readonly href: string };

export interface NoteLine {
  readonly id: 'fire' | 'grove' | 'today' | 'plant';
  readonly text: string;
  readonly action?: NoteAction;
}

export interface ReturnNote {
  readonly title: string;
  readonly lines: readonly NoteLine[];
}

export interface ReturnNoteInput {
  readonly record: DayThreadRecord;
  readonly nowMs: number;
  readonly ringKey: string;
  readonly ringTitle: string;
  /** Is the player close enough to a mark on this ring to act on it? */
  readonly atFire: boolean;
  readonly atGrove: boolean;
  /** Today's shared ring; left out when the player is already on it. */
  readonly today?: { readonly title: string; readonly href: string };
  readonly canPlant: boolean;
  readonly hrefFor: (path: string) => string;
  readonly locale?: string;
  readonly timeZone?: string;
}

const plural = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`;

/** "3 h", "40 min": rounded down, so it never promises more than there is. */
export function formatSpan(ms: number): string {
  if (ms >= HOUR_MS) return `${Math.floor(ms / HOUR_MS)} h`;
  return `${Math.max(1, Math.floor(ms / MINUTE_MS))} min`;
}

/** "at 21:40", "tomorrow at 09:40", "yesterday at 08:10", "on Friday at 08:10", on the player's clock. */
export function formatMoment(
  ms: number,
  nowMs: number,
  locale?: string,
  timeZone?: string,
): string {
  const zone = timeZone ? { timeZone } : {};
  const clock = new Intl.DateTimeFormat(locale, {
    hour: '2-digit',
    minute: '2-digit',
    ...zone,
  }).format(ms);
  const dayKey = new Intl.DateTimeFormat('en-CA', { dateStyle: 'short', ...zone });
  const dayOf = (t: number): number => Date.parse(dayKey.format(t)) / DAY_MS;
  const days = dayOf(ms) - dayOf(nowMs);
  if (days === 0) return `at ${clock}`;
  if (days === 1) return `tomorrow at ${clock}`;
  if (days === -1) return `yesterday at ${clock}`;
  const weekday = new Intl.DateTimeFormat(locale, { weekday: 'long', ...zone }).format(ms);
  return `on ${weekday} at ${clock}`;
}

/** The ring's name from a saved address: `/r/amber-hollow/...` is "Amber Hollow". */
export function ringTitleOfPath(path: string): string {
  return (path.split(/[/?]/)[2] ?? '')
    .split('-')
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

function fireLine(fire: FireMark, input: ReturnNoteInput): NoteLine | undefined {
  const { nowMs, locale, timeZone } = input;
  const left = fire.endsMs - nowMs;
  if (left <= -COLD_FIRE_NEWS_MS) return undefined;
  const here = fire.ringKey === input.ringKey;
  const place = here ? '' : ` on ${ringTitleOfPath(fire.path)}`;
  const text =
    left > 0
      ? `Your fire${place} is still burning, with ${formatSpan(left)} left.`
      : `Your fire${place} went out ${formatMoment(fire.endsMs, nowMs, locale, timeZone)}.`;
  let action: NoteAction;
  if (!here) action = { kind: 'go', label: 'Go there', href: input.hrefFor(fire.path) };
  else if (!input.atFire) action = { kind: 'way', label: 'Show the way', mark: 'fire' };
  else if (left > 0) action = { kind: 'feed', label: 'Add wood' };
  else action = { kind: 'relight', label: 'Light it again' };
  return { id: 'fire', text, action };
}

function groveLine(grove: GroveMark, input: ReturnNoteInput): NoteLine {
  const here = grove.ringKey === input.ringKey;
  const place = here ? '' : ` on ${ringTitleOfPath(grove.path)}`;
  const plant = grove.plant.charAt(0).toLowerCase() + grove.plant.slice(1);
  const days = Math.floor((input.nowMs - grove.plantedMs) / DAY_MS);
  let text: string;
  if (grove.trouble) text = `Your ${plant}${place} is struggling: ${grove.trouble}.`;
  else if (days >= GROVE_DAYS) text = `Your ${plant}${place} has grown into a grove.`;
  else if (days >= SAPLING_DAYS) {
    text = `Your ${plant} saplings${place} are ${plural(days, 'day')} old. A grove in ${plural(GROVE_DAYS - days, 'day')}.`;
  } else {
    const age = days < 1 ? 'has taken root' : `is ${plural(days, 'day')} old`;
    text = `Your ${plant}${place} ${age}. Saplings in ${plural(SAPLING_DAYS - Math.max(0, days), 'day')}.`;
  }
  if (!here) {
    return {
      id: 'grove',
      text,
      action: { kind: 'go', label: 'Go there', href: input.hrefFor(grove.path) },
    };
  }
  return input.atGrove
    ? { id: 'grove', text }
    : { id: 'grove', text, action: { kind: 'way', label: 'Show the way', mark: 'grove' } };
}

/** The note for this visit, or undefined when the player has not been away or nothing is new. */
export function buildReturnNote(input: ReturnNoteInput): ReturnNote | undefined {
  const { record, nowMs, today } = input;
  if (!record.lastSeenMs || nowMs - record.lastSeenMs < AWAY_MS) return undefined;
  const lines: NoteLine[] = [];
  const fire = record.fire && fireLine(record.fire, input);
  if (fire) lines.push(fire);
  if (record.grove) lines.push(groveLine(record.grove, input));
  if (today) {
    lines.push({
      id: 'today',
      text: `Today's ring, the same for everyone, is ${today.title}.`,
      action: { kind: 'go', label: 'Visit', href: today.href },
    });
  }
  if (fire && !record.grove && input.canPlant) {
    lines.push({
      id: 'plant',
      text: 'A fire lasts a day. A planted tree keeps growing for a month.',
      action: { kind: 'seeds', label: 'Gather seeds' },
    });
  }
  if (lines.length === 0) return undefined;
  const home = [record.fire, record.grove].some((m) => m?.ringKey === input.ringKey);
  return {
    title: home ? `Welcome back to ${input.ringTitle}` : 'Welcome back',
    lines,
  };
}

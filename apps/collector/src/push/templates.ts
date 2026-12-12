// The fixed sentences a notification can say (task collector-push-schedule, #4906, design 46).
// The server builds every line from a template id, a ring name and a place; it never accepts
// a sentence from a client (design 40: no text one person wrote reaches a notification).
import { normaliseRingName } from '@arcward/address';

/** The longest line the server will store or send. */
export const MAX_PUSH_TEXT_LENGTH = 120;
/** Generated feature names are at most 28 characters (`@arcward/address` feature names). */
export const MAX_PLACE_NAME_LENGTH = 28;
export const MAX_RING_NAME_LENGTH = 48;

/** `{place}` is replaced by the place phrase. A template without it is about the whole ring. */
export const PUSH_TEMPLATES = {
  eclipse: 'Eclipse over {place} soon.',
  night: 'Night falls at {place} soon.',
  'first-light': 'First light at {place} soon.',
  'storm-rain': 'Heavy rain over {place} soon.',
  'storm-snow': 'Heavy snow over {place} soon.',
  'storm-dust': 'A dust storm reaches {place} soon.',
  migration: 'The migration reaches {place} soon.',
  'season-spring-bloom': 'Spring bloom begins on the ring.',
  'season-summer-peak': 'Summer peak begins on the ring.',
  'season-autumn-drift': 'Autumn drift begins on the ring.',
  'season-winter-refuge': 'Winter refuge begins on the ring.',
  'season-turn': 'The season turns on the ring.',
} as const;

export type PushTemplateId = keyof typeof PUSH_TEMPLATES;

/** What kind of place the line is about. `named` carries a generated name; the rest do not. */
export const PLACE_KINDS = ['camp', 'cairn', 'pin', 'spot', 'named', 'ring'] as const;
export type PushPlaceKind = (typeof PLACE_KINDS)[number];

const PLACE_PHRASES: Readonly<Record<Exclude<PushPlaceKind, 'named' | 'ring'>, string>> = {
  camp: 'your camp',
  cairn: 'your cairn',
  pin: 'your pinned place',
  spot: 'the place you are watching',
};

export interface PushLineParts {
  readonly template: PushTemplateId;
  /** A normalised ring name (`amber-hollow`). */
  readonly ring: string;
  readonly placeKind: PushPlaceKind;
  /** Only with `placeKind: 'named'`: a generated feature name ("the Sorvan Heights"). */
  readonly placeName: string | null;
}

export function isPushTemplateId(value: unknown): value is PushTemplateId {
  return typeof value === 'string' && Object.hasOwn(PUSH_TEMPLATES, value);
}

export function isPushPlaceKind(value: unknown): value is PushPlaceKind {
  return typeof value === 'string' && (PLACE_KINDS as readonly string[]).includes(value);
}

// One to four words of plain letters, the shape every generated feature name has
// ("Mount Sorvan", "the Kelda Narrows"). Digits, punctuation, links and emoji never match.
const GENERATED_NAME_RE = /^[A-Za-z][a-z]{1,15}(?: [A-Za-z][a-z]{1,15}){0,3}$/;

/** A generated place name, or null when the text is not shaped like one. */
export function parseGeneratedName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  if (value.length < 2 || value.length > MAX_PLACE_NAME_LENGTH) return null;
  return GENERATED_NAME_RE.test(value) ? value : null;
}

/** A ring name exactly as addresses carry it, or null. */
export function parseRingName(value: unknown): string | null {
  if (typeof value !== 'string' || value.length === 0) return null;
  if (value.length > MAX_RING_NAME_LENGTH) return null;
  return normaliseRingName(value) === value ? value : null;
}

/** "amber-hollow" as a title: "Amber Hollow". */
export function ringTitle(ring: string): string {
  return ring
    .split('-')
    .map((w) => (w.length > 0 ? w.charAt(0).toUpperCase() + w.slice(1) : w))
    .join(' ');
}

export interface PushLine {
  /** The notification's title: the ring's name. */
  readonly title: string;
  /** The one line of text, at most 120 characters. */
  readonly body: string;
  /** Where a tap goes: the ring's own page on this site. */
  readonly path: string;
  /** Replaces an earlier notification of the same kind for the same ring. */
  readonly tag: string;
}

/** Builds the line, or null when the parts do not fit a template or the limit. */
export function buildPushLine(parts: PushLineParts): PushLine | null {
  if (!isPushTemplateId(parts.template) || !isPushPlaceKind(parts.placeKind)) return null;
  const ring = parseRingName(parts.ring);
  if (ring === null) return null;
  const template: string = PUSH_TEMPLATES[parts.template];
  const needsPlace = template.includes('{place}');
  let body: string;
  if (needsPlace) {
    let phrase: string;
    if (parts.placeKind === 'ring') return null;
    if (parts.placeKind === 'named') {
      const name = parseGeneratedName(parts.placeName);
      if (name === null) return null;
      phrase = name;
    } else {
      if (parts.placeName !== null) return null;
      phrase = PLACE_PHRASES[parts.placeKind];
    }
    body = template.replace('{place}', phrase);
  } else {
    if (parts.placeKind !== 'ring' || parts.placeName !== null) return null;
    body = template;
  }
  if (body.length > MAX_PUSH_TEXT_LENGTH) return null;
  return {
    title: ringTitle(ring),
    body,
    path: `/r/${encodeURIComponent(ring)}`,
    tag: `${parts.template}:${ring}`,
  };
}

// What the push routes accept (task collector-push-schedule, #4906). Everything is checked
// against a fixed shape; a body with any other field (a `text`, a `title`) is refused.
import {
  buildPushLine,
  isPushPlaceKind,
  isPushTemplateId,
  type PushLineParts,
  parseGeneratedName,
  parseRingName,
} from './templates.ts';
import { base64UrlDecode, base64UrlEncode } from './webpush.ts';

/** Pending alerts one subscription may hold. */
export const MAX_PENDING_PER_SUBSCRIPTION = 6;
/** Notifications one subscription gets in one UTC day. */
export const MAX_SENDS_PER_DAY = 3;
/** An alert must be at least this far ahead when it is scheduled. */
export const MIN_LEAD_MS = 30_000;
/** ...and no further ahead than this. */
export const MAX_AHEAD_MS = 7 * 86_400_000;
export const MAX_PUSH_BODY_BYTES = 2048;
const MAX_ENDPOINT_LENGTH = 1024;

/**
 * Push services the server will send to. A subscription's endpoint is a URL the client
 * hands us, so anything else is refused: the Worker must not be a way to make requests to
 * arbitrary hosts.
 */
const PUSH_SERVICE_HOSTS: readonly RegExp[] = [
  /^fcm\.googleapis\.com$/,
  /^[a-z0-9-]+\.push\.services\.mozilla\.com$/,
  /^[a-z0-9-]+\.notify\.windows\.com$/,
  /^[a-z0-9-]+\.push\.apple\.com$/,
];

export function parsePushEndpoint(value: unknown): string | null {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_ENDPOINT_LENGTH) {
    return null;
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '') return null;
  if (url.port !== '' && url.port !== '443') return null;
  if (!PUSH_SERVICE_HOSTS.some((re) => re.test(url.hostname))) return null;
  return url.href === value ? value : null;
}

/** A base64url value of exactly `bytes` bytes, re-encoded in canonical form, or null. */
function parseKey(value: unknown, bytes: number): string | null {
  if (typeof value !== 'string' || value.length > 128) return null;
  const raw = base64UrlDecode(value);
  if (!raw || raw.byteLength !== bytes) return null;
  return base64UrlEncode(raw);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function onlyKeys(rec: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(rec).every((k) => allowed.includes(k));
}

export interface ParsedSubscription {
  readonly endpoint: string;
  readonly p256dh: string;
  readonly auth: string;
}

export type Parsed<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: string };

/** `{ endpoint, keys: { p256dh, auth } }`: what `PushSubscription.toJSON()` gives. */
export function parseSubscribeBody(body: unknown): Parsed<ParsedSubscription> {
  if (!isRecord(body) || !onlyKeys(body, ['endpoint', 'keys', 'expirationTime'])) {
    return { ok: false, error: 'unexpected fields' };
  }
  const endpoint = parsePushEndpoint(body.endpoint);
  if (endpoint === null) return { ok: false, error: 'endpoint is not a known push service' };
  if (!isRecord(body.keys) || !onlyKeys(body.keys, ['p256dh', 'auth'])) {
    return { ok: false, error: 'bad keys' };
  }
  const p256dh = parseKey(body.keys.p256dh, 65);
  const auth = parseKey(body.keys.auth, 16);
  if (p256dh === null || auth === null) return { ok: false, error: 'bad keys' };
  if (base64UrlDecode(p256dh)?.[0] !== 4) return { ok: false, error: 'bad keys' };
  return { ok: true, value: { endpoint, p256dh, auth } };
}

/** Who is asking: the endpoint and its shared secret, which only that browser has. */
export interface ParsedOwner {
  readonly endpoint: string;
  readonly auth: string;
}

function parseOwnerFields(body: Record<string, unknown>): ParsedOwner | null {
  const endpoint = parsePushEndpoint(body.endpoint);
  const auth = parseKey(body.auth, 16);
  return endpoint === null || auth === null ? null : { endpoint, auth };
}

export function parseOwnerBody(body: unknown): Parsed<ParsedOwner> {
  if (!isRecord(body) || !onlyKeys(body, ['endpoint', 'auth'])) {
    return { ok: false, error: 'unexpected fields' };
  }
  const owner = parseOwnerFields(body);
  return owner ? { ok: true, value: owner } : { ok: false, error: 'bad subscription' };
}

export interface ParsedSchedule {
  readonly owner: ParsedOwner;
  readonly atMs: number;
  readonly parts: PushLineParts;
  /** The line as it will be sent. */
  readonly text: string;
}

/** `{ endpoint, auth, atMs, template, ring, place: { kind, name? } }` and nothing else. */
export function parseScheduleBody(body: unknown, nowMs: number): Parsed<ParsedSchedule> {
  if (
    !isRecord(body) ||
    !onlyKeys(body, ['endpoint', 'auth', 'atMs', 'template', 'ring', 'place'])
  ) {
    // Free text has no field to arrive in: `text`, `title`, `body` and the rest land here.
    return { ok: false, error: 'unexpected fields' };
  }
  const owner = parseOwnerFields(body);
  if (!owner) return { ok: false, error: 'bad subscription' };
  const atMs = body.atMs;
  if (typeof atMs !== 'number' || !Number.isSafeInteger(atMs)) {
    return { ok: false, error: 'bad time' };
  }
  if (atMs < nowMs + MIN_LEAD_MS || atMs > nowMs + MAX_AHEAD_MS) {
    return { ok: false, error: 'time out of range' };
  }
  if (!isPushTemplateId(body.template)) return { ok: false, error: 'unknown template' };
  const ring = parseRingName(body.ring);
  if (ring === null) return { ok: false, error: 'bad ring name' };
  const place = body.place;
  if (!isRecord(place) || !onlyKeys(place, ['kind', 'name']) || !isPushPlaceKind(place.kind)) {
    return { ok: false, error: 'bad place' };
  }
  let placeName: string | null = null;
  if (place.name !== undefined) {
    placeName = parseGeneratedName(place.name);
    if (placeName === null) return { ok: false, error: 'place name is not a generated name' };
  }
  const parts: PushLineParts = {
    template: body.template,
    ring,
    placeKind: place.kind,
    placeName,
  };
  const line = buildPushLine(parts);
  if (line === null) return { ok: false, error: 'place does not fit the template' };
  return { ok: true, value: { owner, atMs, parts, text: line.body } };
}

const ALERT_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function parseAlertId(value: unknown): string | null {
  return typeof value === 'string' && ALERT_ID_RE.test(value) ? value : null;
}

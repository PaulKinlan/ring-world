// Strict validation for shared signal fires (`POST /r/:ring/fires`, `POST /r/:ring/fires/:id/feed`,
// `GET /r/:ring/fires`, design 52, #4927).
// Fires carry position ONLY (`pos`: `{ ts0, s, u, h }`); any extra field is refused so no message,
// label, or arbitrary metadata can ever enter or leak.
import { normalisePos, type RingPos } from '@arcward/core';
import type { Check } from '../lib/validate.ts';

/** How long a newly lit fire burns: 12 real hours (choice SF1). */
export const SIGNAL_FIRES_BURN_S = 12 * 3600;
/** Burn duration added per feed: 12 real hours (choice SF1). */
export const SIGNAL_FIRES_FEED_S = 12 * 3600;
/** Maximum remaining burn time from `nowS`: 24 real hours (choice SF1). */
export const SIGNAL_FIRES_MAX_LEFT_S = 24 * 3600;
/** Maximum active alight fires per author identity on one ring. */
export const SIGNAL_FIRES_MAX_PER_AUTHOR = 3;
/** Minimum 3D distance between two alight fires on the same ring, metres. */
export const SIGNAL_FIRES_MIN_SPACING_M = 50;
/** Upper bound on alight fires returned/stored per ring. */
export const SIGNAL_FIRES_MAX_PER_RING = 4096;
/** Public GET list cache max-age (`60 s`). */
export const SIGNAL_FIRES_LIST_CACHE_S = 60;
/** Maximum POST request body size for `/r/:ring/fires` and `/feed` (`4 KiB`). */
export const SIGNAL_FIRES_MAX_POST_BYTES = 4096;
/** Per-identity hourly write quota (`24/hr` human, `8/hr` agent) before IP cap. */
export const SIGNAL_FIRES_HOURLY_LIMIT_HUMAN = 24;
export const SIGNAL_FIRES_HOURLY_LIMIT_AGENT = 8;

const MIN_H_M = -10_000;
const MAX_H_M = 100_000;

const RING_KEY_RE = /^[a-z0-9][a-z0-9._:,-]{0,95}$/i;
const FIRE_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,63}$/;
const AUTHOR_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,63}$/;
const AGENT_AUTHOR_RE = /^agent:[a-z0-9][a-z0-9_-]{0,23}:[a-zA-Z0-9][a-zA-Z0-9._-]{0,31}$/;

const POST_KEYS = ['pos'] as const;
const POS_KEYS = ['ts0', 's', 'u', 'h'] as const;

export interface SignalFireRingBounds {
  readonly circumferenceM: number;
  readonly widthM: number;
}

export interface ParsedSignalFirePost {
  readonly pos: RingPos;
}

export type SignalFireRouteTarget =
  | { readonly kind: 'collection'; readonly ringKey: string }
  | { readonly kind: 'feed'; readonly ringKey: string; readonly fireId: string };

function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === null || proto === Object.prototype;
}

function hasControlChar(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x20 || c === 0x7f) return true;
  }
  return false;
}

function extraKeys(obj: Record<string, unknown>, allowed: readonly string[]): string[] {
  return Object.keys(obj).filter((k) => !allowed.includes(k));
}

function safeDecode(seg: string): string | null {
  try {
    return decodeURIComponent(seg);
  } catch {
    return null;
  }
}

export function hasSignalFirePathTraversal(pathname: string): boolean {
  let current = pathname;
  for (let pass = 0; pass <= 3; pass++) {
    if (current.includes('\\') || current.includes('\0') || hasControlChar(current)) return true;
    for (const seg of current.split('/')) {
      if (seg === '.' || seg === '..') return true;
    }
    const decoded = current
      .split('/')
      .map((seg) => safeDecode(seg) ?? seg)
      .join('/');
    if (decoded === current) break;
    current = decoded;
  }
  return false;
}

/** Parses and canonicalizes `:ring` path segment into a safe non-empty key, or `null`. */
export function parseSignalFireRingKey(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().toLowerCase();
  if (!RING_KEY_RE.test(trimmed) || hasControlChar(trimmed)) return null;
  if (trimmed === '.' || trimmed === '..' || trimmed.includes('..')) return null;
  return trimmed;
}

/** Validates `:id` fire ID path segment, or `null`. */
export function parseSignalFireId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!FIRE_ID_RE.test(trimmed) || trimmed === '.' || trimmed === '..' || trimmed.includes('..')) {
    return null;
  }
  return trimmed;
}

/** Validates an explicit author header (`X-Arcward-Player-Id` / `X-Arcward-Author-Id`). */
export function parseSignalFireAuthorId(
  raw: unknown,
): { id: string; kind: 'human' | 'agent' } | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || hasControlChar(trimmed)) return null;
  if (trimmed.startsWith('agent:')) {
    return AGENT_AUTHOR_RE.test(trimmed) ? { id: trimmed, kind: 'agent' } : null;
  }
  return AUTHOR_ID_RE.test(trimmed) ? { id: trimmed, kind: 'human' } : null;
}

/** True when `pathname` targets `/r/:ring/fires` or `/r/:ring/fires/:id/feed`. */
export function isSignalFiresPath(pathname: string): boolean {
  return parseSignalFiresPath(pathname) !== null;
}

/**
 * Parses `/r/:ring/fires` and `/r/:ring/fires/:id/feed` strictly so normal SPA ring pages
 * (`/r/amber-hollow`, `/r/anything/deep`) stay untouched.
 */
export function parseSignalFiresPath(pathname: string): SignalFireRouteTarget | null {
  if (typeof pathname !== 'string' || !pathname.startsWith('/r/')) return null;
  if (hasSignalFirePathTraversal(pathname)) return null;
  const parts = pathname.slice('/r/'.length).split('/');
  if (parts.length !== 2 && parts.length !== 4) return null;
  if (parts[1] !== 'fires') return null;

  const decodedRing = safeDecode(parts[0] ?? '');
  if (decodedRing === null || decodedRing.includes('/')) return null;
  const ringKey = parseSignalFireRingKey(decodedRing);
  if (!ringKey) return null;

  if (parts.length === 2) {
    return { kind: 'collection', ringKey };
  }
  if (parts[3] !== 'feed') return null;
  const decodedId = safeDecode(parts[2] ?? '');
  if (decodedId === null || decodedId.includes('/')) return null;
  const fireId = parseSignalFireId(decodedId);
  if (!fireId) return null;
  return { kind: 'feed', ringKey, fireId };
}

/**
 * Validates `POST /r/:ring/fires` JSON payload: strictly `{ pos: { ts0, s, u, h } }`.
 * Refuses ANY extra top-level or nested field, non-finite numbers, invalid `ts0`, or out-of-bounds `u`.
 */
export function checkSignalFirePostInput(
  raw: unknown,
  ring: SignalFireRingBounds,
): Check<ParsedSignalFirePost> {
  if (!isPlainObject(raw)) {
    return { ok: false, error: 'request body must be a JSON object with pos' };
  }
  const extraTop = extraKeys(raw, POST_KEYS);
  if (extraTop.length > 0) {
    return {
      ok: false,
      error: `unexpected field${extraTop.length > 1 ? 's' : ''} (${extraTop.join(', ')}); signal fires accept position only`,
    };
  }
  if (!Object.hasOwn(raw, 'pos')) {
    return { ok: false, error: 'missing required pos field' };
  }
  const rawPos = raw.pos;
  if (!isPlainObject(rawPos)) {
    return { ok: false, error: 'pos must be an object with { ts0, s, u, h }' };
  }
  const extraPos = extraKeys(rawPos, POS_KEYS);
  if (extraPos.length > 0) {
    return {
      ok: false,
      error: `unexpected pos field${extraPos.length > 1 ? 's' : ''} (${extraPos.join(', ')})`,
    };
  }

  for (const key of POS_KEYS) {
    if (!Object.hasOwn(rawPos, key)) {
      return { ok: false, error: `pos.${key} is required` };
    }
    const v = rawPos[key];
    if (typeof v !== 'number' || !Number.isFinite(v)) {
      return { ok: false, error: `pos.${key} must be a finite number` };
    }
  }

  const ts0 = rawPos.ts0 as number;
  const s = rawPos.s as number;
  const u = rawPos.u as number;
  const h = rawPos.h as number;

  if (!Number.isSafeInteger(ts0)) {
    return { ok: false, error: 'pos.ts0 must be a safe integer' };
  }
  if (h < MIN_H_M || h > MAX_H_M) {
    return { ok: false, error: `pos.h out of valid elevation bounds [${MIN_H_M}, ${MAX_H_M}]` };
  }
  const halfWidthM = ring.widthM / 2;
  if (!(ring.widthM > 0) || !(ring.circumferenceM > 0) || Math.abs(u) > halfWidthM) {
    return { ok: false, error: 'out-of-bounds: fire u lies beyond ring land width' };
  }

  const normalised = normalisePos({ ts0, s, u, h }, ring.circumferenceM);
  return { ok: true, value: { pos: normalised } };
}

/** Validates `POST /r/:ring/fires/:id/feed` optional body: empty text or `{}` only; extra fields refused. */
export function checkSignalFireFeedBody(rawText: string): Check<null> {
  if (rawText.trim() === '') return { ok: true, value: null };
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { ok: false, error: 'body must be valid JSON' };
  }
  if (!isPlainObject(parsed)) {
    return { ok: false, error: 'feed body must be empty or {}' };
  }
  const extra = Object.keys(parsed);
  if (extra.length > 0) {
    return {
      ok: false,
      error: `unexpected field${extra.length > 1 ? 's' : ''} (${extra.join(', ')})`,
    };
  }
  return { ok: true, value: null };
}

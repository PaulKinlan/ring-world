// Which ring a shared-world key names, and how long it is (#5901, M4 gap G1).
//
// Shared routes key a ring by its canonical `ringKey(spec)` (`gen:seed:hash`). The hash covers
// the whole built spec, overrides included, so the server cannot rebuild the spec from the key.
// A writer therefore sends the spec it hashed, in canonical form, in `x-arcward-ring-spec`
// (base64url). The server re-hashes it: only when the hash gives back exactly the key in the
// path is the spec's circumference used. A forged spec hashes to some other key, which is a
// separate (empty) world, so it cannot change where edits land on a real ring.
//
// A key without `:` is a ring name (the form shared edits used before #5901). It still
// resolves through `ringSpecFromName`, so older clients and agents keep working.
import type { RingSpec } from '@arcward/core';
import { presets, ringKey, ringSpecFromName } from '@arcward/ringspec';

/** Request header carrying the writer's canonical spec (base64url of `canonicalSpec`). */
export const RING_SPEC_HEADER = 'x-arcward-ring-spec';

/** Canonical spec JSON is ~1-3 KB; refuse anything larger before decoding. */
const RING_SPEC_HEADER_MAX_CHARS = 8192;

const CANONICAL_KEY_RE = /^[a-z0-9][a-z0-9._-]{0,63}:[0-9a-f]{16}:[0-9a-f]{16}$/;
const FALLBACK_CIRCUMFERENCE_M = 262_144;
const MAX_CACHE = 256;

const cache = new Map<string, number>();

type RingCircumference =
  | { readonly ok: true; readonly circumferenceM: number }
  | { readonly ok: false; readonly code: 'ring_spec_required' | 'ring_spec_mismatch' };

/** True for a canonical `gen:seed16:hash16` ring key (as opposed to a legacy ring name). */
export function isCanonicalRingKey(key: string): boolean {
  return CANONICAL_KEY_RE.test(key);
}

function remember(key: string, c: number): number {
  if (cache.size >= MAX_CACHE) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, c);
  return c;
}

function recall(key: string): number | undefined {
  const c = cache.get(key);
  if (c !== undefined) {
    cache.delete(key);
    cache.set(key, c);
  }
  return c;
}

function validCircumference(c: unknown): c is number {
  return typeof c === 'number' && Number.isFinite(c) && c > 0;
}

function decodeBase64Url(raw: string): string | null {
  if (!/^[A-Za-z0-9_-]+={0,2}$/.test(raw)) return null;
  try {
    const b64 = raw.replace(/-/g, '+').replace(/_/g, '/');
    const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

/**
 * The spec in `header` if, and only if, it hashes to `key`. `canonicalSpec` writes bigints as
 * 16 hex digits; only `seed` is a bigint in a spec, so it is turned back before re-hashing.
 */
export function verifyRingSpecHeader(key: string, header: string | null): RingSpec | null {
  if (typeof header !== 'string' || header.length === 0) return null;
  if (header.length > RING_SPEC_HEADER_MAX_CHARS) return null;
  const text = decodeBase64Url(header.trim());
  if (text === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const obj = parsed as Record<string, unknown>;
  const seed = obj.seed;
  if (typeof seed !== 'string' || !/^[0-9a-f]{16}$/.test(seed)) return null;
  const spec = { ...obj, seed: BigInt(`0x${seed}`) } as unknown as RingSpec;
  let computed: string;
  try {
    computed = ringKey(spec);
  } catch {
    return null;
  }
  return computed === key ? spec : null;
}

function legacyNameCircumference(name: string): number {
  const preset = Object.hasOwn(presets, name) ? presets[name] : undefined;
  try {
    const { spec } = ringSpecFromName(name, preset);
    return validCircumference(spec.circumferenceM) ? spec.circumferenceM : FALLBACK_CIRCUMFERENCE_M;
  } catch {
    return FALLBACK_CIRCUMFERENCE_M;
  }
}

/**
 * Circumference for a write to `ringKey`. Canonical keys need a verified spec header the first
 * time an isolate sees them (cached afterwards); legacy names resolve from the name.
 */
export function resolveRingCircumference(ringKey: string, request: Request): RingCircumference {
  const cached = recall(ringKey);
  if (cached !== undefined) return { ok: true, circumferenceM: cached };
  if (!isCanonicalRingKey(ringKey)) {
    return { ok: true, circumferenceM: remember(ringKey, legacyNameCircumference(ringKey)) };
  }
  const header = request.headers.get(RING_SPEC_HEADER);
  if (header === null || header.trim() === '') return { ok: false, code: 'ring_spec_required' };
  const spec = verifyRingSpecHeader(ringKey, header);
  if (!spec || !validCircumference(spec.circumferenceM)) {
    return { ok: false, code: 'ring_spec_mismatch' };
  }
  return { ok: true, circumferenceM: remember(ringKey, spec.circumferenceM) };
}

/** Test hook: forget every cached circumference. */
export function clearRingCircumferenceCache(): void {
  cache.clear();
}

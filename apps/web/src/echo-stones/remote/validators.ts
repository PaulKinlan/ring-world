import { floorMod, type RingPos, TILE_BASE_M } from '@arcward/core';
import { isSharedRoutePath } from '../../base-path.ts';
import {
  ECHO_STONE_BORDER_MARGIN_M,
  ECHO_STONE_MAX_AUDIO_BYTES,
  ECHO_STONE_MAX_REGION_COORD,
  ECHO_STONE_REGION_EDGE_M,
  type EchoStoneAudioContentType,
  type EchoStoneRegionCoord,
  type UnitNormal3,
} from './types.ts';

const RING_KEY_RE = /^[a-z0-9][a-z0-9._:-]{0,95}$/;
const OBJECT_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,63}$/;
const AUTHOR_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,63}$/;
const AUDIO_KEY_RE = /^[0-9a-f]{64}$/;
const INT32_MIN = -0x80000000;
const INT32_MAX = 0x7fffffff;

export function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function own(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

export function normZero(n: number): number {
  return Object.is(n, -0) ? 0 : n;
}

function hasControlOrAngleBracket(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) return true;
    if (code === 0x3c || code === 0x3e) return true;
  }
  return false;
}

/** True iff `pathname` addresses a canonical `/w/<ring>` shared world (never `/r/` or `/`). */
export function isSharedWorldPathname(pathname: string | null | undefined): boolean {
  return isSharedRoutePath(pathname);
}

/** True on a `/w/` shared world: `app.route.kind === 'shared'`, else `isSharedWorldPathname`. */
export function detectSharedEchoWorld(
  app: { readonly route?: { readonly kind?: string } | null } | null | undefined,
  explicitPathname?: string,
  win?: Pick<Window, 'location'> | null,
): boolean {
  if (app && typeof app === 'object' && Object.hasOwn(app, 'route')) {
    const route = app.route;
    if (route && typeof route === 'object' && Object.hasOwn(route, 'kind')) {
      return route.kind === 'shared';
    }
  }
  let pathname: string | undefined;
  if (typeof explicitPathname === 'string') {
    pathname = explicitPathname;
  } else {
    try {
      if (typeof win?.location?.pathname === 'string') {
        pathname = win.location.pathname;
      } else if (typeof globalThis.location?.pathname === 'string') {
        pathname = globalThis.location.pathname;
      }
    } catch {
      pathname = '/';
    }
  }
  return isSharedWorldPathname(pathname);
}

/** Strict 64-char lowercase hex SHA-256 `audioKey` validator (blocks arbitrary fetch paths). */
export function isValidEchoAudioKey(raw: unknown): raw is string {
  return typeof raw === 'string' && AUDIO_KEY_RE.test(raw);
}

/** Validates an Echo-Stone `objectId` (`1..64` safe identifier chars). */
export function isValidEchoObjectId(raw: unknown): raw is string {
  return (
    typeof raw === 'string' &&
    OBJECT_ID_RE.test(raw) &&
    raw !== '__proto__' &&
    raw !== 'constructor' &&
    raw !== 'prototype'
  );
}

/** Validates a normalized collector `ringKey` (`^[a-z0-9][a-z0-9._:-]{0,95}$`, no `..`). */
export function isValidEchoRingKey(raw: unknown): raw is string {
  return typeof raw === 'string' && RING_KEY_RE.test(raw) && !raw.includes('..');
}

export function parseAuthorId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (
    !AUTHOR_ID_RE.test(trimmed) ||
    trimmed === '__proto__' ||
    trimmed === 'constructor' ||
    trimmed === 'prototype'
  ) {
    return null;
  }
  return trimmed;
}

export function isBoundedRegionCoord(n: unknown): n is number {
  return (
    typeof n === 'number' && Number.isSafeInteger(n) && Math.abs(n) <= ECHO_STONE_MAX_REGION_COORD
  );
}

/** Sanitizes a transcript or report reason (`1..maxLen`, rejecting control chars and `<`/`>`). */
export function sanitizeEchoTextField(raw: unknown, maxLen: number): string | null {
  if (typeof raw !== 'string') return null;
  if (hasControlOrAngleBracket(raw)) return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > maxLen) return null;
  return trimmed;
}

export function parseRingPos(raw: unknown): RingPos | null {
  if (!isPlainObject(raw)) return null;
  const ts0 = own(raw, 'ts0');
  const s = own(raw, 's');
  const u = own(raw, 'u');
  const h = own(raw, 'h');
  if (
    typeof ts0 !== 'number' ||
    !Number.isSafeInteger(ts0) ||
    ts0 < INT32_MIN ||
    ts0 > INT32_MAX ||
    typeof s !== 'number' ||
    !Number.isFinite(s) ||
    Math.abs(s) > 1e6 ||
    typeof u !== 'number' ||
    !Number.isFinite(u) ||
    Math.abs(u) > 1e10 ||
    typeof h !== 'number' ||
    !Number.isFinite(h) ||
    Math.abs(h) > 1e7
  ) {
    return null;
  }
  return {
    ts0: normZero(ts0),
    s: normZero(s),
    u: normZero(u),
    h: normZero(h),
  };
}

export function parseUnitNormal3(raw: unknown): UnitNormal3 | null {
  if (!Array.isArray(raw) || raw.length !== 3) return null;
  const x = raw[0];
  const y = raw[1];
  const z = raw[2];
  if (
    typeof x !== 'number' ||
    !Number.isFinite(x) ||
    typeof y !== 'number' ||
    !Number.isFinite(y) ||
    typeof z !== 'number' ||
    !Number.isFinite(z)
  ) {
    return null;
  }
  const len = Math.hypot(x, y, z);
  if (!Number.isFinite(len) || len < 1e-4 || len > 1e6) return null;
  return [normZero(x / len), normZero(y / len), normZero(z / len)];
}

/** Wrap-safe 2,048 m region `(rs, ru)` for `pos`, as the collector's `regionForEchoPos`. */
export function regionForEchoPos(
  pos: Readonly<RingPos>,
  circumferenceM: number,
): EchoStoneRegionCoord {
  const safeCirc = Number.isFinite(circumferenceM) && circumferenceM > 0 ? circumferenceM : 262_144;
  const tilesPerRing = safeCirc / TILE_BASE_M;
  const ts0 = Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const s = Number.isFinite(pos.s) ? pos.s : 0;
  const u = Number.isFinite(pos.u) ? pos.u : 0;
  const wrappedTs0 =
    Number.isFinite(tilesPerRing) && tilesPerRing > 0 ? floorMod(ts0, tilesPerRing) : 0;
  const rawS = wrappedTs0 * TILE_BASE_M + s;
  const absS = Number.isFinite(rawS) ? floorMod(rawS, safeCirc) : 0;
  const regionsAround = Math.max(1, Math.round(safeCirc / ECHO_STONE_REGION_EDGE_M));
  const rs = normZero(floorMod(Math.floor(absS / ECHO_STONE_REGION_EDGE_M), regionsAround));
  const ru = normZero(Math.floor(u / ECHO_STONE_REGION_EDGE_M));
  return { rs, ru };
}

/** The region of `pos` plus any neighbour within `borderMarginM` of a seam (stones stay audible). */
export function regionsNearEchoPos(
  pos: Readonly<RingPos>,
  circumferenceM: number,
  borderMarginM = ECHO_STONE_BORDER_MARGIN_M,
): EchoStoneRegionCoord[] {
  const primary = regionForEchoPos(pos, circumferenceM);
  const safeMargin =
    Number.isFinite(borderMarginM) && borderMarginM > 0
      ? Math.min(ECHO_STONE_REGION_EDGE_M * 0.45, borderMarginM)
      : 0;
  if (safeMargin <= 0) return [primary];

  const safeCirc = Number.isFinite(circumferenceM) && circumferenceM > 0 ? circumferenceM : 262_144;
  const tilesPerRing = safeCirc / TILE_BASE_M;
  const wrappedTs0 =
    Number.isFinite(tilesPerRing) && tilesPerRing > 0
      ? floorMod(Number.isFinite(pos.ts0) ? pos.ts0 : 0, tilesPerRing)
      : 0;
  const rawS = wrappedTs0 * TILE_BASE_M + (Number.isFinite(pos.s) ? pos.s : 0);
  const absS = Number.isFinite(rawS) ? floorMod(rawS, safeCirc) : 0;
  const u = Number.isFinite(pos.u) ? pos.u : 0;
  const regionsAround = Math.max(1, Math.round(safeCirc / ECHO_STONE_REGION_EDGE_M));

  const localS = floorMod(absS, ECHO_STONE_REGION_EDGE_M);
  const localU = floorMod(u, ECHO_STONE_REGION_EDGE_M);

  const rsList = [primary.rs];
  if (regionsAround > 1) {
    if (localS < safeMargin) {
      const prevRs = normZero(floorMod(primary.rs - 1, regionsAround));
      if (!rsList.includes(prevRs)) rsList.push(prevRs);
    } else if (localS > ECHO_STONE_REGION_EDGE_M - safeMargin) {
      const nextRs = normZero(floorMod(primary.rs + 1, regionsAround));
      if (!rsList.includes(nextRs)) rsList.push(nextRs);
    }
  }

  const ruList = [primary.ru];
  if (localU < safeMargin) {
    ruList.push(normZero(primary.ru - 1));
  } else if (localU > ECHO_STONE_REGION_EDGE_M - safeMargin) {
    ruList.push(normZero(primary.ru + 1));
  }

  const out: EchoStoneRegionCoord[] = [];
  for (const rs of rsList) {
    for (const ru of ruList) {
      out.push({ rs, ru });
    }
  }
  return out;
}

/** Client-side pre-flight check matching collector audio content-type, 128 KiB cap, and magic bytes. */
export function validateClientEchoAudio(
  bytes: Uint8Array,
  contentType: string,
):
  | {
      readonly ok: true;
      readonly contentType: EchoStoneAudioContentType;
      readonly byteLength: number;
    }
  | {
      readonly ok: false;
      readonly status: 400 | 413 | 415;
      readonly code: 'invalid_input' | 'payload_too_large' | 'unsupported_media_type';
      readonly error: string;
    } {
  const baseType = contentType.split(';')[0]?.trim().toLowerCase() ?? '';
  if (baseType !== 'audio/ogg' && baseType !== 'audio/webm') {
    return {
      ok: false,
      status: 415,
      code: 'unsupported_media_type',
      error: 'Content-Type must be audio/ogg or audio/webm',
    };
  }
  if (bytes.byteLength > ECHO_STONE_MAX_AUDIO_BYTES) {
    return {
      ok: false,
      status: 413,
      code: 'payload_too_large',
      error: `audio clip exceeds ${ECHO_STONE_MAX_AUDIO_BYTES} bytes (128 KiB)`,
    };
  }
  if (bytes.byteLength < 4) {
    return {
      ok: false,
      status: 400,
      code: 'invalid_input',
      error: 'audio clip is empty or truncated',
    };
  }
  const b0 = bytes[0];
  const b1 = bytes[1];
  const b2 = bytes[2];
  const b3 = bytes[3];
  if (baseType === 'audio/ogg') {
    if (b0 !== 0x4f || b1 !== 0x67 || b2 !== 0x67 || b3 !== 0x53) {
      return {
        ok: false,
        status: 415,
        code: 'unsupported_media_type',
        error: 'audio/ogg payload failed OggS magic-byte verification',
      };
    }
  } else if (b0 !== 0x1a || b1 !== 0x45 || b2 !== 0xdf || b3 !== 0xa3) {
    return {
      ok: false,
      status: 415,
      code: 'unsupported_media_type',
      error: 'audio/webm payload failed EBML magic-byte verification',
    };
  }
  return { ok: true, contentType: baseType, byteLength: bytes.byteLength };
}

export function normalizeOrigin(raw: string | undefined): string {
  if (typeof raw === 'string') {
    const trimmed = raw.trim().replace(/\/+$/, '');
    if (!trimmed || trimmed === 'null') return '';
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return parsed.origin;
    } catch {
      return '';
    }
    return '';
  }
  try {
    const o = globalThis.location?.origin;
    if (typeof o === 'string' && o !== 'null') {
      const parsed = new URL(o);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return parsed.origin;
    }
  } catch {
    return '';
  }
  return '';
}

export function regionKey(rs: number, ru: number): string {
  return `${rs},${ru}`;
}

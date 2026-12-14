// M4 shared-world Echo-Stones HTTP sync client (`apps/web/src/echo-stones/remote.ts`, Refs #193):
// - Enforces strict zero-network silence on untouched `/r/` rings and bare `/` (only activates on `/w/`
//   or `app.route?.kind === 'shared'`).
// - Matches `apps/collector/src/routes/echo-stones.ts` bit-for-bit:
//   - `PUT  /_/w/:ringKey/echo-stones/audio` (`<= 128 KiB` `audio/ogg` or `audio/webm`, magic-checked)
//   - `GET  /_/w/:ringKey/echo-stones/audio/:audioKey` (strict `/^[0-9a-f]{64}$/` client guard)
//   - `POST /_/w/:ringKey/echo-stones` (`201`/`200`, handles `403 protected_zone`, `409`, `429` cleanly)
//   - `GET  /_/w/:ringKey/echo-stones/:rs/:ru?since=&limit=&hideAgents=1` (Level-5 2,048 m)
//   - `POST /_/w/:ringKey/echo-stones/:objectId/report` (immediate local hide + server report)
// - Never sends a client-chosen author, viewer, or reporter id (#5902). The collector resolves the
//   caller from the server-issued identity cookie (or agent token) on every read and write.
// - Exposes per-author mute (`muteAuthor`/`unmuteAuthor`), `hideAgents`, and clean `stop()` cancelling
//   all poll timers and in-flight `AbortController` requests.
import type { EchoCadence, EchoTimbre } from '@arcward/audio';
import { floorMod, type RingPos, TILE_BASE_M } from '@arcward/core';
import { obs } from '@arcward/obs';
import { isReported, onReportsChanged } from './report-visibility.ts';

/** Collector HTTP route prefix for shared-world endpoints (matches `@arcward/collector`). */
export const ECHO_STONES_ENDPOINT_PREFIX = '/_/w/';

/** Exact Level-5 terrain tile edge (`2,048 m`), matching collector `WORLD_REGION_EDGE_M`. */
export const ECHO_STONE_REGION_EDGE_M = 2048;

/** Inclusive magnitude limit for region coordinates matching collector `WORLD_MAX_REGION_COORD`. */
export const ECHO_STONE_MAX_REGION_COORD = 1_000_000_000;

/** Distance from a 2,048 m region boundary within which adjacent regions are also polled. */
export const ECHO_STONE_BORDER_MARGIN_M = 64;

/** Maximum Echo-Stone voice clip upload/download byte size (`128 KiB`). */
export const ECHO_STONE_MAX_AUDIO_BYTES = 131_072;

/** Maximum accessible transcript length in characters (`280`). */
export const ECHO_STONE_MAX_TRANSCRIPT_LEN = 280;

/** Maximum moderation report reason length in characters (`120`). */
export const ECHO_STONE_MAX_REASON_LEN = 120;

/** Default region polling interval on `/w/` shared worlds, ms. */
export const ECHO_STONE_DEFAULT_POLL_MS = 10_000;

/** Upper bound for polling interval, ms. */
export const ECHO_STONE_MAX_POLL_MS = 3_600_000;

/** Default & maximum per-region page size matching collector routes. */
export const ECHO_STONE_DEFAULT_LIMIT = 200;
export const ECHO_STONE_MAX_LIMIT = 500;

/** Upper bound on cached remote Echo-Stone records in memory to prevent unbounded growth. */
export const ECHO_STONE_MAX_CACHED_STONES = 512;

/**
 * Local placeholder author id used only for optimistic local records, object ids, and mute
 * bookkeeping when no explicit identity is supplied. Never sent to the collector (#5902).
 */
export const DEFAULT_ECHO_AUTHOR_ID = 'explorer-local';

/** Default moderation report reason when caller omits one. */
export const DEFAULT_ECHO_REPORT_REASON = 'inappropriate';

export const ECHO_STONE_AUDIO_CONTENT_TYPES = ['audio/ogg', 'audio/webm'] as const;
export type EchoStoneAudioContentType = (typeof ECHO_STONE_AUDIO_CONTENT_TYPES)[number];

export type EchoStoneAuthorKind = 'human' | 'agent';
export type EchoAudioStorageKind = 'r2' | 'd1';
export type UnitNormal3 = readonly [number, number, number];

const TIMBRE_SET = new Set<string>(['crystal', 'brass', 'basalt', 'reed']);
const CADENCE_SET = new Set<string>([
  'beacon',
  'welcome',
  'warning',
  'wonder',
  'farewell',
  'mystery',
]);
const RING_KEY_RE = /^[a-z0-9][a-z0-9._:-]{0,95}$/;
const OBJECT_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,63}$/;
const AUTHOR_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,63}$/;
const AGENT_ID_RE = /^agent:[a-z0-9][a-z0-9_-]{0,23}:[a-zA-Z0-9][a-zA-Z0-9._-]{0,31}$/;
const AUDIO_KEY_RE = /^[0-9a-f]{64}$/;
const INT32_MIN = -0x80000000;
const INT32_MAX = 0x7fffffff;
const DEFAULT_UP_NORMAL: UnitNormal3 = Object.freeze([0, 0, 1]);

export interface EchoStoneRegionCoord {
  readonly rs: number;
  readonly ru: number;
}

export interface RemoteEchoStoneRecord {
  readonly seq: number;
  readonly ringKey: string;
  readonly objectId: string;
  readonly rs: number;
  readonly ru: number;
  readonly authorId: string;
  readonly authorKind: EchoStoneAuthorKind;
  readonly timbre: EchoTimbre;
  readonly cadence: EchoCadence;
  readonly pos: RingPos;
  readonly normal: UnitNormal3;
  readonly audioKey: string | null;
  readonly transcript: string;
  readonly createdSimS: number;
  readonly createdAt: number;
}

export interface RemoteEchoStonePlaceInput {
  readonly objectId: string;
  readonly authorId?: string;
  readonly authorKind?: EchoStoneAuthorKind;
  readonly timbre: EchoTimbre;
  readonly cadence: EchoCadence;
  readonly pos: Readonly<RingPos>;
  readonly normal?: UnitNormal3;
  readonly audioKey?: string | null;
  readonly transcript: string;
  readonly createdSimS?: number;
}

export interface ParsedRegionEchoStonesPage {
  readonly ringKey: string;
  readonly rs: number;
  readonly ru: number;
  readonly since: number;
  readonly nextSeq: number;
  readonly stones: readonly RemoteEchoStoneRecord[];
  readonly removedIds: readonly string[];
  readonly nextRemovedSeq: number;
}

export type UploadEchoAudioResult =
  | {
      readonly ok: true;
      readonly status: number;
      readonly audioKey: string;
      readonly byteLength: number;
      readonly contentType: EchoStoneAudioContentType;
      readonly storage: EchoAudioStorageKind;
      readonly duplicate: boolean;
    }
  | {
      readonly ok: false;
      readonly status: number;
      readonly code: string;
      readonly error: string;
    };

export type FetchEchoAudioResult =
  | {
      readonly ok: true;
      readonly status: number;
      readonly audioKey: string;
      readonly contentType: EchoStoneAudioContentType;
      readonly byteLength: number;
      readonly bytes: Uint8Array;
    }
  | {
      readonly ok: false;
      readonly status: number;
      readonly code: string;
      readonly error: string;
    };

export type PlaceRemoteEchoStoneResult =
  | {
      readonly ok: true;
      readonly status: number;
      readonly duplicate: boolean;
      readonly seq: number;
      readonly stone: RemoteEchoStoneRecord | null;
    }
  | {
      readonly ok: false;
      readonly status: number;
      readonly code: string;
      readonly error: string;
    };

export type PollRegionEchoStonesResult =
  | {
      readonly ok: true;
      readonly status: number;
      readonly rs: number;
      readonly ru: number;
      readonly since: number;
      readonly nextSeq: number;
      readonly stones: readonly RemoteEchoStoneRecord[];
      readonly addedCount: number;
    }
  | {
      readonly ok: false;
      readonly status: number;
      readonly rs: number;
      readonly ru: number;
      readonly code: string;
      readonly error: string;
    };

export type ReportRemoteEchoStoneResult =
  | {
      readonly ok: true;
      readonly status: number;
      readonly localOnly: boolean;
      readonly reported: boolean;
      readonly duplicate: boolean;
      readonly reportCount: number;
      readonly hiddenForReporter: boolean;
      readonly hiddenGlobally: boolean;
    }
  | {
      readonly ok: false;
      readonly status: number;
      readonly hiddenLocally: boolean;
      readonly code: string;
      readonly error: string;
    };

export interface SharedEchoStonesStatus {
  readonly active: boolean;
  readonly sharedMode: boolean;
  readonly ringKey: string;
  readonly authorId: string;
  readonly hideAgents: boolean;
  readonly activeRegion: EchoStoneRegionCoord | null;
  readonly cachedCount: number;
  readonly visibleCount: number;
  readonly reportedCount: number;
  readonly mutedAuthorCount: number;
  readonly inFlightCount: number;
  readonly online: boolean;
}

export interface SharedEchoStonesClientOptions {
  readonly origin?: string;
  readonly ringKey?: string;
  readonly circumferenceM?: number;
  readonly authorId?: string;
  /** True on `/w/<ring>` shared worlds; false enforces strict `/r/` zero-network silence. */
  readonly sharedMode?: boolean;
  readonly hideAgents?: boolean;
  readonly pollIntervalMs?: number;
  readonly limit?: number;
  readonly borderMarginM?: number;
  readonly fetchFn?: typeof fetch;
  readonly doc?: Pick<
    Document,
    'visibilityState' | 'addEventListener' | 'removeEventListener'
  > | null;
  readonly win?: Pick<Window, 'addEventListener' | 'removeEventListener'> | null;
  readonly nav?: Pick<Navigator, 'onLine'> | null;
  readonly onStonesChange?: () => void;
}

export interface SharedEchoStonesClient {
  readonly sharedMode: boolean;
  readonly ringKey: string;
  readonly authorId: string;
  start(): void;
  stop(): void;
  setRing(ringKey: string, circumferenceM: number, sharedMode?: boolean): void;
  setPosition(pos: Readonly<RingPos> | null | undefined): EchoStoneRegionCoord | null;
  setHideAgents(hide: boolean): void;
  getHideAgents(): boolean;
  muteAuthor(authorId: string): boolean;
  unmuteAuthor(authorId: string): boolean;
  isAuthorMuted(authorId: string): boolean;
  getMutedAuthors(): readonly string[];
  isStoneReported(objectId: string): boolean;
  isStoneRemoved(objectId: string): boolean;
  getVisibleStones(): readonly RemoteEchoStoneRecord[];
  getStone(objectId: string): RemoteEchoStoneRecord | null;
  uploadAudio(
    bytes: Uint8Array | ArrayBuffer,
    contentType: EchoStoneAudioContentType,
  ): Promise<UploadEchoAudioResult>;
  fetchAudio(audioKey: string): Promise<FetchEchoAudioResult>;
  placeStone(input: RemoteEchoStonePlaceInput): Promise<PlaceRemoteEchoStoneResult>;
  pollRegion(
    rs: number,
    ru: number,
    opts?: { readonly limit?: number },
  ): Promise<PollRegionEchoStonesResult>;
  pollNow(): Promise<PollRegionEchoStonesResult[]>;
  reportStone(objectId: string, reason?: string): Promise<ReportRemoteEchoStoneResult>;
  status(): SharedEchoStonesStatus;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function own(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function normZero(n: number): number {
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
  if (typeof pathname !== 'string') return false;
  return pathname === '/w' || pathname.startsWith('/w/');
}

/**
 * Detects whether the active app session is on a `/w/` shared world.
 * Prefers explicit `app.route?.kind === 'shared'` when present, otherwise checks `pathname`
 * strictly via `isSharedWorldPathname`. Returns `false` on `/r/` untouched worlds and bare `/`.
 */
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

function parseAuthorId(raw: unknown): string | null {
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

function isBoundedRegionCoord(n: unknown): n is number {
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

function parseRingPos(raw: unknown): RingPos | null {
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

function parseUnitNormal3(raw: unknown): UnitNormal3 | null {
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

/**
 * Computes canonical Level-5 (`2,048 m`) wrap-safe region coordinates `(rs, ru)` for `pos`,
 * matching `apps/collector/src/echo-stones/validate.ts:regionForEchoPos`.
 */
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

/**
 * Returns the primary Level-5 `2,048 m` region plus any border-adjacent wrapped regions when
 * `pos` lies within `borderMarginM` of a region seam (so stones across a seam remain audible).
 */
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

/** Prototype-safe parser for a single remote Echo-Stone record returned by the collector. */
export function parseRemoteEchoStoneRecord(raw: unknown): RemoteEchoStoneRecord | null {
  if (!isPlainObject(raw)) return null;
  const seq = own(raw, 'seq');
  const rawRingKey = own(raw, 'ringKey');
  const rawObjectId = own(raw, 'objectId');
  const rs = own(raw, 'rs');
  const ru = own(raw, 'ru');
  const authorId = parseAuthorId(own(raw, 'authorId'));
  const authorKind = own(raw, 'authorKind');
  const timbre = own(raw, 'timbre');
  const cadence = own(raw, 'cadence');
  const pos = parseRingPos(own(raw, 'pos'));
  const normal = parseUnitNormal3(own(raw, 'normal')) ?? DEFAULT_UP_NORMAL;
  const rawAudioKey = own(raw, 'audioKey');
  const transcript = sanitizeEchoTextField(own(raw, 'transcript'), ECHO_STONE_MAX_TRANSCRIPT_LEN);
  const createdSimS = own(raw, 'createdSimS');
  const createdAt = own(raw, 'createdAt');

  if (
    typeof seq !== 'number' ||
    !Number.isSafeInteger(seq) ||
    seq < 1 ||
    typeof rawRingKey !== 'string' ||
    !isValidEchoRingKey(rawRingKey.trim().toLowerCase()) ||
    !isValidEchoObjectId(rawObjectId) ||
    !isBoundedRegionCoord(rs) ||
    !isBoundedRegionCoord(ru) ||
    !authorId ||
    (authorKind !== 'human' && authorKind !== 'agent') ||
    typeof timbre !== 'string' ||
    !TIMBRE_SET.has(timbre) ||
    typeof cadence !== 'string' ||
    !CADENCE_SET.has(cadence) ||
    !pos ||
    !transcript ||
    typeof createdSimS !== 'number' ||
    !Number.isFinite(createdSimS) ||
    createdSimS < 0 ||
    typeof createdAt !== 'number' ||
    !Number.isFinite(createdAt)
  ) {
    return null;
  }

  let audioKey: string | null = null;
  if (rawAudioKey !== null && rawAudioKey !== undefined) {
    if (!isValidEchoAudioKey(rawAudioKey)) return null;
    audioKey = rawAudioKey;
  }

  return {
    seq,
    ringKey: rawRingKey.trim().toLowerCase(),
    objectId: rawObjectId,
    rs: normZero(rs),
    ru: normZero(ru),
    authorId,
    authorKind,
    timbre: timbre as EchoTimbre,
    cadence: cadence as EchoCadence,
    pos,
    normal,
    audioKey,
    transcript,
    createdSimS: normZero(createdSimS),
    createdAt: normZero(createdAt),
  };
}

/** Prototype-safe parser for `GET /_/w/:ringKey/echo-stones/:rs/:ru` JSON responses. */
export function parseRegionEchoStonesResponse(raw: unknown): ParsedRegionEchoStonesPage | null {
  if (!isPlainObject(raw)) return null;
  const rawRingKey = own(raw, 'ringKey');
  const rs = own(raw, 'rs');
  const ru = own(raw, 'ru');
  const since = own(raw, 'since');
  const nextSeq = own(raw, 'nextSeq');
  const rawStones = own(raw, 'stones');
  // Older collectors omit both fields.
  const removedIds = own(raw, 'removedIds') ?? [];
  const nextRemovedSeq = own(raw, 'nextRemovedSeq') ?? 0;

  if (
    typeof rawRingKey !== 'string' ||
    !isValidEchoRingKey(rawRingKey.trim().toLowerCase()) ||
    !isBoundedRegionCoord(rs) ||
    !isBoundedRegionCoord(ru) ||
    typeof since !== 'number' ||
    !Number.isSafeInteger(since) ||
    since < 0 ||
    typeof nextSeq !== 'number' ||
    !Number.isSafeInteger(nextSeq) ||
    nextSeq < 0 ||
    !Array.isArray(removedIds) ||
    removedIds.length > ECHO_STONE_MAX_LIMIT ||
    typeof nextRemovedSeq !== 'number' ||
    !Number.isSafeInteger(nextRemovedSeq) ||
    nextRemovedSeq < 0 ||
    !Array.isArray(rawStones)
  ) {
    return null;
  }

  const stones: RemoteEchoStoneRecord[] = [];
  const cap = Math.min(rawStones.length, ECHO_STONE_MAX_LIMIT);
  for (let i = 0; i < cap; i++) {
    const parsed = parseRemoteEchoStoneRecord(rawStones[i]);
    if (parsed) stones.push(parsed);
  }

  return {
    ringKey: rawRingKey.trim().toLowerCase(),
    rs: normZero(rs),
    ru: normZero(ru),
    since,
    nextSeq,
    stones,
    removedIds: removedIds.filter(isValidEchoObjectId),
    nextRemovedSeq,
  };
}

function normalizeOrigin(raw: string | undefined): string {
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

function safeObsCount(name: string, n: number): void {
  try {
    obs.count(name, n);
  } catch {
    // Isolate telemetry errors.
  }
}

function extractServerError(
  raw: unknown,
  fallbackStatus: number,
): { readonly code: string; readonly error: string } {
  if (isPlainObject(raw)) {
    const rawCode = own(raw, 'code');
    const rawErr = own(raw, 'error');
    const code =
      typeof rawCode === 'string' && rawCode.trim() ? rawCode.trim() : `http_${fallbackStatus}`;
    const error =
      typeof rawErr === 'string' && rawErr.trim() ? rawErr.trim() : `HTTP ${fallbackStatus}`;
    return { code, error };
  }
  return { code: `http_${fallbackStatus}`, error: `HTTP ${fallbackStatus}` };
}

async function safeReadJson(res: Response): Promise<unknown> {
  try {
    return await res.json();
  } catch {
    return null;
  }
}

function toUint8Array(input: Uint8Array | ArrayBuffer): Uint8Array | null {
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  return null;
}

function regionKey(rs: number, ru: number): string {
  return `${rs},${ru}`;
}

/**
 * Creates the M4 shared-world Echo-Stones HTTP sync client (`/_/w/:ringKey/echo-stones`).
 * Enforces strict zero-network silence whenever `sharedMode === false` (`/r/` or bare `/`).
 */
export function createSharedEchoStonesClient(
  opts: SharedEchoStonesClientOptions = {},
): SharedEchoStonesClient {
  const safeOpts: SharedEchoStonesClientOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};

  const origin = normalizeOrigin(safeOpts.origin);
  const pollIntervalMs =
    typeof safeOpts.pollIntervalMs === 'number' && Number.isFinite(safeOpts.pollIntervalMs)
      ? Math.min(ECHO_STONE_MAX_POLL_MS, Math.max(0, Math.floor(safeOpts.pollIntervalMs)))
      : ECHO_STONE_DEFAULT_POLL_MS;
  const defaultLimit =
    typeof safeOpts.limit === 'number' && Number.isSafeInteger(safeOpts.limit) && safeOpts.limit > 0
      ? Math.min(ECHO_STONE_MAX_LIMIT, safeOpts.limit)
      : ECHO_STONE_DEFAULT_LIMIT;
  const borderMarginM =
    typeof safeOpts.borderMarginM === 'number' && Number.isFinite(safeOpts.borderMarginM)
      ? Math.max(0, safeOpts.borderMarginM)
      : ECHO_STONE_BORDER_MARGIN_M;
  const fetchFn: typeof fetch | null =
    typeof safeOpts.fetchFn === 'function'
      ? safeOpts.fetchFn
      : typeof globalThis.fetch === 'function'
        ? globalThis.fetch.bind(globalThis)
        : null;
  const doc = safeOpts.doc !== undefined ? safeOpts.doc : (globalThis.document ?? null);
  const win = safeOpts.win !== undefined ? safeOpts.win : (globalThis.window ?? null);
  const nav = safeOpts.nav !== undefined ? safeOpts.nav : (globalThis.navigator ?? null);
  const onStonesChange =
    typeof safeOpts.onStonesChange === 'function' ? safeOpts.onStonesChange : undefined;

  const authorId = parseAuthorId(safeOpts.authorId) ?? DEFAULT_ECHO_AUTHOR_ID;

  let ringKey = typeof safeOpts.ringKey === 'string' ? safeOpts.ringKey.trim().toLowerCase() : '';
  let circumferenceM =
    typeof safeOpts.circumferenceM === 'number' &&
    Number.isFinite(safeOpts.circumferenceM) &&
    safeOpts.circumferenceM > 0
      ? safeOpts.circumferenceM
      : 262_144;
  let sharedMode = Boolean(safeOpts.sharedMode);
  let hideAgents = Boolean(safeOpts.hideAgents);
  let started = false;
  let stopped = false;
  let polling = false;
  let ringGen = 0;
  let activeRegion: EchoStoneRegionCoord | null = null;
  let lastPos: RingPos | null = null;
  let pollTimer: ReturnType<typeof setInterval> | null = null;

  const stones = new Map<string, RemoteEchoStoneRecord>();
  const regionCursors = new Map<string, number>();
  const removalCursors = new Map<string, number>();
  // Protect optimistic placements and late POST replies as well as the remote cache.
  const recentlyRemoved = new Set<string>();
  const reportedIds = new Set<string>();
  let offReports: (() => void) | undefined;
  const reported = (id: string) =>
    reportedIds.has(id) || (sharedMode && isReported('echo-stone', ringKey, id));
  const mutedAuthors = new Set<string>();
  const activeControllers = new Set<AbortController>();

  const notifyChange = (): void => {
    if (stopped || !onStonesChange) return;
    try {
      onStonesChange();
    } catch {
      // Isolate observer callback failures.
    }
  };

  const isOnline = (): boolean => nav?.onLine !== false;

  const canNetwork = (): boolean =>
    !stopped && sharedMode && isValidEchoRingKey(ringKey) && fetchFn !== null && isOnline();

  const abortAllInFlight = (): void => {
    for (const ctrl of activeControllers) {
      try {
        ctrl.abort();
      } catch {
        // Ignore already-aborted controllers.
      }
    }
    activeControllers.clear();
  };

  const clearPollTimer = (): void => {
    if (pollTimer !== null) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  };

  const trackedFetch = async (
    url: string,
    init: RequestInit,
  ): Promise<
    { readonly res: Response } | { readonly aborted: boolean; readonly error: string }
  > => {
    if (!fetchFn) {
      return { aborted: false, error: 'fetch unavailable' };
    }
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    if (controller) activeControllers.add(controller);
    try {
      const res = await fetchFn(url, {
        ...init,
        ...(controller ? { signal: controller.signal } : {}),
      });
      return { res };
    } catch (err) {
      const aborted =
        controller?.signal.aborted === true || (err instanceof Error && err.name === 'AbortError');
      const msg = err instanceof Error ? err.message : 'network request failed';
      return { aborted, error: msg };
    } finally {
      if (controller) activeControllers.delete(controller);
    }
  };

  const isRecordVisible = (rec: RemoteEchoStoneRecord): boolean => {
    if (reported(rec.objectId) || mutedAuthors.has(rec.authorId)) return false;
    if (hideAgents && (rec.authorKind === 'agent' || rec.authorId.startsWith('agent:'))) {
      return false;
    }
    return true;
  };

  const storeRemoteRecord = (rec: RemoteEchoStoneRecord): boolean => {
    if (recentlyRemoved.has(rec.objectId)) return false;
    const existing = stones.get(rec.objectId);
    if (existing && existing.seq >= rec.seq) return false;
    if (!existing && stones.size >= ECHO_STONE_MAX_CACHED_STONES) {
      const oldestKey = stones.keys().next().value;
      if (oldestKey !== undefined) stones.delete(oldestKey);
    }
    stones.set(rec.objectId, rec);
    return isRecordVisible(rec);
  };

  const baseEchoUrl = (): string =>
    `${origin}${ECHO_STONES_ENDPOINT_PREFIX}${encodeURIComponent(ringKey)}/echo-stones`;

  const pollRegion = async (
    rs: number,
    ru: number,
    pollOpts?: { readonly limit?: number },
  ): Promise<PollRegionEchoStonesResult> => {
    const safeRs = isBoundedRegionCoord(rs) ? normZero(rs) : 0;
    const safeRu = isBoundedRegionCoord(ru) ? normZero(ru) : 0;
    if (!isBoundedRegionCoord(rs) || !isBoundedRegionCoord(ru)) {
      return {
        ok: false,
        status: 400,
        rs: safeRs,
        ru: safeRu,
        code: 'invalid_input',
        error: 'invalid region coordinates',
      };
    }
    if (!sharedMode) {
      return {
        ok: false,
        status: 0,
        rs: safeRs,
        ru: safeRu,
        code: 'disabled_untouched_world',
        error: 'remote echo-stones sync is disabled on untouched worlds',
      };
    }
    if (!canNetwork()) {
      return {
        ok: false,
        status: 0,
        rs: safeRs,
        ru: safeRu,
        code: 'offline_or_inactive',
        error: 'network sync unavailable',
      };
    }

    const rKey = regionKey(safeRs, safeRu);
    const since = regionCursors.get(rKey) ?? 0;
    const rawLimit = pollOpts?.limit ?? defaultLimit;
    const limit =
      typeof rawLimit === 'number' && Number.isSafeInteger(rawLimit) && rawLimit > 0
        ? Math.min(ECHO_STONE_MAX_LIMIT, rawLimit)
        : defaultLimit;

    const params = new URLSearchParams();
    params.set('since', String(since));
    const removedSince = removalCursors.get(rKey) ?? 0;
    params.set('removedSince', String(removedSince));
    params.set('limit', String(limit));
    if (hideAgents) {
      params.set('hideAgents', '1');
    }

    const genAtStart = ringGen;
    const keyAtStart = ringKey;
    const url = `${baseEchoUrl()}/${safeRs}/${safeRu}?${params.toString()}`;
    const outcome = await trackedFetch(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
    });
    if ('error' in outcome) {
      return {
        ok: false,
        status: 0,
        rs: safeRs,
        ru: safeRu,
        code: outcome.aborted ? 'aborted' : 'network_error',
        error: outcome.error,
      };
    }
    if (stopped || genAtStart !== ringGen || keyAtStart !== ringKey) {
      return {
        ok: false,
        status: 0,
        rs: safeRs,
        ru: safeRu,
        code: 'stale_ring',
        error: 'ring changed while polling',
      };
    }

    const { res } = outcome;
    if (!res.ok) {
      const body = await safeReadJson(res);
      const err = extractServerError(body, res.status);
      return {
        ok: false,
        status: res.status,
        rs: safeRs,
        ru: safeRu,
        code: err.code,
        error: err.error,
      };
    }

    const rawBody = await safeReadJson(res);
    const page = parseRegionEchoStonesResponse(rawBody);
    if (
      !page ||
      stopped ||
      genAtStart !== ringGen ||
      page.ringKey !== ringKey ||
      page.rs !== safeRs ||
      page.ru !== safeRu ||
      removedSince !== (removalCursors.get(rKey) ?? 0)
    ) {
      return {
        ok: false,
        status: res.status,
        rs: safeRs,
        ru: safeRu,
        code: 'invalid_response',
        error: 'malformed region echo-stones payload',
      };
    }

    const nextCursor = Math.max(regionCursors.get(rKey) ?? 0, page.nextSeq);
    regionCursors.set(rKey, nextCursor);
    removalCursors.set(rKey, Math.max(removedSince, page.nextRemovedSeq));
    for (const id of page.removedIds) {
      stones.delete(id);
      recentlyRemoved.add(id);
      if (recentlyRemoved.size > ECHO_STONE_MAX_CACHED_STONES) {
        const oldest = recentlyRemoved.values().next().value;
        if (oldest !== undefined) recentlyRemoved.delete(oldest);
      }
    }

    let addedVisible = 0;
    for (const rec of page.stones) {
      if (storeRemoteRecord(rec)) {
        addedVisible += 1;
      }
    }
    if (addedVisible > 0) {
      safeObsCount('echo_stones.remote.synced', addedVisible);
    }
    if (addedVisible > 0 || page.removedIds.length > 0) notifyChange();

    return {
      ok: true,
      status: res.status,
      rs: page.rs,
      ru: page.ru,
      since: page.since,
      nextSeq: nextCursor,
      stones: page.stones,
      addedCount: addedVisible,
    };
  };

  const pollNow = async (): Promise<PollRegionEchoStonesResult[]> => {
    if (!canNetwork() || polling) return [];
    if (doc?.visibilityState === 'hidden') return [];
    const targets = lastPos
      ? regionsNearEchoPos(lastPos, circumferenceM, borderMarginM)
      : activeRegion
        ? [activeRegion]
        : [];
    if (targets.length === 0) return [];
    polling = true;
    const results: PollRegionEchoStonesResult[] = [];
    try {
      for (const coord of targets) {
        if (stopped || !canNetwork()) break;
        results.push(await pollRegion(coord.rs, coord.ru));
      }
    } finally {
      polling = false;
    }
    return results;
  };

  const schedulePolling = (): void => {
    clearPollTimer();
    if (!started || stopped || !sharedMode || pollIntervalMs <= 0) return;
    pollTimer = setInterval(() => {
      if (stopped || !sharedMode) {
        clearPollTimer();
        return;
      }
      if (doc?.visibilityState === 'hidden') return;
      void pollNow();
    }, pollIntervalMs);
  };

  const onVisibilityChange = (): void => {
    if (stopped || !sharedMode) return;
    if (doc?.visibilityState === 'visible') {
      void pollNow();
    }
  };

  const onOnline = (): void => {
    if (stopped || !sharedMode) return;
    void pollNow();
  };

  const uploadAudio = async (
    rawBytes: Uint8Array | ArrayBuffer,
    contentType: EchoStoneAudioContentType,
  ): Promise<UploadEchoAudioResult> => {
    const bytes = toUint8Array(rawBytes);
    if (!bytes) {
      return {
        ok: false,
        status: 400,
        code: 'invalid_input',
        error: 'audio payload must be Uint8Array or ArrayBuffer',
      };
    }
    const checked = validateClientEchoAudio(bytes, contentType);
    if (!checked.ok) {
      return checked;
    }
    if (!sharedMode) {
      return {
        ok: false,
        status: 0,
        code: 'disabled_untouched_world',
        error: 'remote echo-stones audio upload is disabled on untouched worlds',
      };
    }
    if (!canNetwork()) {
      return {
        ok: false,
        status: 0,
        code: 'offline_or_inactive',
        error: 'network sync unavailable',
      };
    }

    const bodyCopy = new Uint8Array(bytes.byteLength);
    bodyCopy.set(bytes);
    const url = `${baseEchoUrl()}/audio`;
    const outcome = await trackedFetch(url, {
      method: 'PUT',
      headers: { 'Content-Type': checked.contentType },
      body: bodyCopy,
    });
    if ('error' in outcome) {
      return {
        ok: false,
        status: 0,
        code: outcome.aborted ? 'aborted' : 'network_error',
        error: outcome.error,
      };
    }

    const { res } = outcome;
    const raw = await safeReadJson(res);
    if (!res.ok) {
      const err = extractServerError(raw, res.status);
      return { ok: false, status: res.status, code: err.code, error: err.error };
    }
    if (!isPlainObject(raw)) {
      return {
        ok: false,
        status: res.status,
        code: 'invalid_response',
        error: 'malformed audio upload response',
      };
    }
    const audioKey = own(raw, 'audioKey');
    const byteLength = own(raw, 'byteLength');
    const ct = own(raw, 'contentType');
    const storage = own(raw, 'storage');
    const duplicate = own(raw, 'duplicate') === true;
    if (
      !isValidEchoAudioKey(audioKey) ||
      typeof byteLength !== 'number' ||
      !Number.isSafeInteger(byteLength) ||
      byteLength < 4 ||
      byteLength > ECHO_STONE_MAX_AUDIO_BYTES ||
      (ct !== 'audio/ogg' && ct !== 'audio/webm') ||
      (storage !== 'r2' && storage !== 'd1')
    ) {
      return {
        ok: false,
        status: res.status,
        code: 'invalid_response',
        error: 'malformed audio upload metadata',
      };
    }
    return {
      ok: true,
      status: res.status,
      audioKey,
      byteLength,
      contentType: ct,
      storage,
      duplicate,
    };
  };

  const fetchAudio = async (audioKey: string): Promise<FetchEchoAudioResult> => {
    // Strict client-side `/^[0-9a-f]{64}$/` guard before any network call.
    if (!isValidEchoAudioKey(audioKey)) {
      return {
        ok: false,
        status: 400,
        code: 'invalid_input',
        error: 'audioKey must be a 64-character lowercase hex SHA-256 digest',
      };
    }
    if (!sharedMode) {
      return {
        ok: false,
        status: 0,
        code: 'disabled_untouched_world',
        error: 'remote echo-stones audio fetch is disabled on untouched worlds',
      };
    }
    if (!canNetwork()) {
      return {
        ok: false,
        status: 0,
        code: 'offline_or_inactive',
        error: 'network sync unavailable',
      };
    }

    const url = `${baseEchoUrl()}/audio/${audioKey}`;
    const outcome = await trackedFetch(url, { method: 'GET' });
    if ('error' in outcome) {
      return {
        ok: false,
        status: 0,
        code: outcome.aborted ? 'aborted' : 'network_error',
        error: outcome.error,
      };
    }

    const { res } = outcome;
    if (!res.ok) {
      const body = await safeReadJson(res);
      const err = extractServerError(body, res.status);
      return { ok: false, status: res.status, code: err.code, error: err.error };
    }

    const rawCt = (res.headers?.get?.('Content-Type') ?? '').split(';')[0]?.trim().toLowerCase();
    const contentType: EchoStoneAudioContentType =
      rawCt === 'audio/webm' ? 'audio/webm' : 'audio/ogg';

    let bytes: Uint8Array;
    try {
      const buf = await res.arrayBuffer();
      bytes = new Uint8Array(buf);
    } catch {
      return {
        ok: false,
        status: res.status,
        code: 'invalid_response',
        error: 'failed to read audio clip bytes',
      };
    }
    if (bytes.byteLength < 4 || bytes.byteLength > ECHO_STONE_MAX_AUDIO_BYTES) {
      return {
        ok: false,
        status: res.status,
        code: 'payload_too_large',
        error: 'downloaded audio clip outside valid size bounds',
      };
    }

    return {
      ok: true,
      status: res.status,
      audioKey,
      contentType,
      byteLength: bytes.byteLength,
      bytes,
    };
  };

  const placeStone = async (
    input: RemoteEchoStonePlaceInput,
  ): Promise<PlaceRemoteEchoStoneResult> => {
    if (!isPlainObject(input as unknown)) {
      return { ok: false, status: 400, code: 'invalid_input', error: 'invalid placement payload' };
    }
    if (!isValidEchoObjectId(input.objectId)) {
      return { ok: false, status: 400, code: 'invalid_input', error: 'invalid objectId' };
    }
    const effectiveAuthorId = parseAuthorId(input.authorId ?? authorId);
    if (!effectiveAuthorId) {
      return { ok: false, status: 400, code: 'invalid_input', error: 'invalid authorId' };
    }
    const effectiveAuthorKind: EchoStoneAuthorKind =
      input.authorKind ?? (effectiveAuthorId.startsWith('agent:') ? 'agent' : 'human');
    if (effectiveAuthorKind === 'agent' && !AGENT_ID_RE.test(effectiveAuthorId)) {
      return {
        ok: false,
        status: 400,
        code: 'invalid_input',
        error: 'agent authorId must match agent:<provider>:<name>',
      };
    }
    if (effectiveAuthorKind === 'human' && effectiveAuthorId.startsWith('agent:')) {
      return {
        ok: false,
        status: 400,
        code: 'invalid_input',
        error: 'human authorId must not use reserved agent: prefix',
      };
    }
    if (!TIMBRE_SET.has(input.timbre) || !CADENCE_SET.has(input.cadence)) {
      return { ok: false, status: 400, code: 'invalid_input', error: 'invalid timbre or cadence' };
    }
    const pos = parseRingPos(input.pos);
    if (!pos) {
      return { ok: false, status: 400, code: 'invalid_input', error: 'invalid pos' };
    }
    const normal = input.normal !== undefined ? parseUnitNormal3(input.normal) : DEFAULT_UP_NORMAL;
    if (!normal) {
      return { ok: false, status: 400, code: 'invalid_input', error: 'invalid surface normal' };
    }
    const transcript = sanitizeEchoTextField(input.transcript, ECHO_STONE_MAX_TRANSCRIPT_LEN);
    if (!transcript) {
      return { ok: false, status: 400, code: 'invalid_input', error: 'invalid transcript' };
    }
    let audioKey: string | null = null;
    if (input.audioKey !== undefined && input.audioKey !== null) {
      if (!isValidEchoAudioKey(input.audioKey)) {
        return { ok: false, status: 400, code: 'invalid_input', error: 'invalid audioKey' };
      }
      audioKey = input.audioKey;
    }
    const createdSimS =
      typeof input.createdSimS === 'number' &&
      Number.isFinite(input.createdSimS) &&
      input.createdSimS >= 0 &&
      input.createdSimS <= 1e12
        ? normZero(input.createdSimS)
        : 0;

    if (!sharedMode) {
      return {
        ok: false,
        status: 0,
        code: 'disabled_untouched_world',
        error: 'remote echo-stones placement is disabled on untouched worlds',
      };
    }
    if (!canNetwork()) {
      return {
        ok: false,
        status: 0,
        code: 'offline_or_inactive',
        error: 'network sync unavailable',
      };
    }

    const genAtStart = ringGen;
    const keyAtStart = ringKey;
    // Author fields are attributed server-side from the verified identity (#4859, #5902).
    const payload: Record<string, unknown> = {
      objectId: input.objectId,
      timbre: input.timbre,
      cadence: input.cadence,
      pos,
      normal,
      transcript,
      createdSimS,
      ...(audioKey !== null ? { audioKey } : {}),
    };

    const outcome = await trackedFetch(baseEchoUrl(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(payload),
    });
    if ('error' in outcome) {
      return {
        ok: false,
        status: 0,
        code: outcome.aborted ? 'aborted' : 'network_error',
        error: outcome.error,
      };
    }

    const { res } = outcome;
    const raw = await safeReadJson(res);
    if (!res.ok) {
      const err = extractServerError(raw, res.status);
      return { ok: false, status: res.status, code: err.code, error: err.error };
    }
    if (!isPlainObject(raw)) {
      return {
        ok: false,
        status: res.status,
        code: 'invalid_response',
        error: 'malformed placement response',
      };
    }

    const duplicate = own(raw, 'duplicate') === true;
    const rawSeq = own(raw, 'seq');
    const seq =
      typeof rawSeq === 'number' && Number.isSafeInteger(rawSeq) && rawSeq >= 1 ? rawSeq : 0;
    const stone = parseRemoteEchoStoneRecord(own(raw, 'stone'));

    if (!stopped && genAtStart === ringGen && keyAtStart === ringKey && stone) {
      if (storeRemoteRecord(stone)) {
        notifyChange();
      }
    }

    return {
      ok: true,
      status: res.status,
      duplicate,
      seq,
      stone,
    };
  };

  const reportStone = async (
    objectId: string,
    reason?: string,
  ): Promise<ReportRemoteEchoStoneResult> => {
    if (!isValidEchoObjectId(objectId)) {
      return {
        ok: false,
        status: 400,
        hiddenLocally: false,
        code: 'invalid_input',
        error: 'invalid objectId',
      };
    }

    // Immediate local hide before any network round-trip so reported stones vanish instantaneously.
    const newlyHidden = !reportedIds.has(objectId);
    reportedIds.add(objectId);
    const hadCached = stones.delete(objectId);
    if (newlyHidden || hadCached) {
      notifyChange();
    }

    if (!sharedMode) {
      return {
        ok: true,
        status: 0,
        localOnly: true,
        reported: true,
        duplicate: !newlyHidden,
        reportCount: 0,
        hiddenForReporter: true,
        hiddenGlobally: false,
      };
    }

    if (!canNetwork()) {
      return {
        ok: false,
        status: 0,
        hiddenLocally: true,
        code: 'offline_or_inactive',
        error: 'hidden locally; network unavailable to submit report',
      };
    }

    const safeReason =
      sanitizeEchoTextField(reason ?? DEFAULT_ECHO_REPORT_REASON, ECHO_STONE_MAX_REASON_LEN) ??
      DEFAULT_ECHO_REPORT_REASON;

    const url = `${baseEchoUrl()}/${encodeURIComponent(objectId)}/report`;
    const outcome = await trackedFetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ reason: safeReason }),
    });
    if ('error' in outcome) {
      return {
        ok: false,
        status: 0,
        hiddenLocally: true,
        code: outcome.aborted ? 'aborted' : 'network_error',
        error: outcome.error,
      };
    }

    const { res } = outcome;
    const raw = await safeReadJson(res);
    if (!res.ok) {
      const err = extractServerError(raw, res.status);
      return {
        ok: false,
        status: res.status,
        hiddenLocally: true,
        code: err.code,
        error: err.error,
      };
    }

    if (!isPlainObject(raw)) {
      return {
        ok: true,
        status: res.status,
        localOnly: false,
        reported: true,
        duplicate: false,
        reportCount: 1,
        hiddenForReporter: true,
        hiddenGlobally: false,
      };
    }

    const rawCount = own(raw, 'reportCount');
    const reportCount =
      typeof rawCount === 'number' && Number.isSafeInteger(rawCount) && rawCount >= 0
        ? rawCount
        : 1;
    return {
      ok: true,
      status: res.status,
      localOnly: false,
      reported: own(raw, 'reported') !== false,
      duplicate: own(raw, 'duplicate') === true,
      reportCount,
      hiddenForReporter: own(raw, 'hiddenForReporter') !== false,
      hiddenGlobally: own(raw, 'hiddenGlobally') === true,
    };
  };

  const client: SharedEchoStonesClient = {
    get sharedMode() {
      return sharedMode;
    },
    get ringKey() {
      return ringKey;
    },
    get authorId() {
      return authorId;
    },

    start(): void {
      if (stopped || started) return;
      started = true;
      offReports = onReportsChanged(notifyChange);
      if (!sharedMode) return;
      try {
        doc?.addEventListener('visibilitychange', onVisibilityChange);
      } catch {
        // Ignore listener attachment errors in minimal hosts.
      }
      try {
        win?.addEventListener('online', onOnline);
      } catch {
        // Ignore listener attachment errors in minimal hosts.
      }
      schedulePolling();
      if (activeRegion !== null || lastPos !== null) {
        void pollNow();
      }
    },

    stop(): void {
      if (stopped) return;
      stopped = true;
      offReports?.();
      started = false;
      clearPollTimer();
      abortAllInFlight();
      try {
        doc?.removeEventListener('visibilitychange', onVisibilityChange);
      } catch {
        // Ignore listener removal errors.
      }
      try {
        win?.removeEventListener('online', onOnline);
      } catch {
        // Ignore listener removal errors.
      }
    },

    setRing(nextRingKey: string, nextCircumferenceM: number, nextSharedMode?: boolean): void {
      if (stopped) return;
      const cleanKey = typeof nextRingKey === 'string' ? nextRingKey.trim().toLowerCase() : '';
      const cleanCirc =
        typeof nextCircumferenceM === 'number' &&
        Number.isFinite(nextCircumferenceM) &&
        nextCircumferenceM > 0
          ? nextCircumferenceM
          : 262_144;
      const nextShared = nextSharedMode !== undefined ? Boolean(nextSharedMode) : sharedMode;
      const changed =
        cleanKey !== ringKey || cleanCirc !== circumferenceM || nextShared !== sharedMode;
      ringKey = cleanKey;
      circumferenceM = cleanCirc;
      sharedMode = nextShared;
      if (!changed) return;

      ringGen += 1;
      abortAllInFlight();
      stones.clear();
      recentlyRemoved.clear();
      removalCursors.clear();
      regionCursors.clear();
      activeRegion = lastPos ? regionForEchoPos(lastPos, circumferenceM) : null;

      if (!sharedMode) {
        clearPollTimer();
      } else if (started) {
        try {
          doc?.addEventListener('visibilitychange', onVisibilityChange);
        } catch {
          // Ignore duplicate or unsupported listeners.
        }
        try {
          win?.addEventListener('online', onOnline);
        } catch {
          // Ignore duplicate or unsupported listeners.
        }
        schedulePolling();
        if (activeRegion !== null) {
          void pollNow();
        }
      }
      notifyChange();
    },

    setPosition(pos: Readonly<RingPos> | null | undefined): EchoStoneRegionCoord | null {
      if (stopped || !pos) return activeRegion;
      const parsed = parseRingPos(pos);
      if (!parsed) return activeRegion;
      lastPos = parsed;
      const nextRegion = regionForEchoPos(parsed, circumferenceM);
      const regionChanged =
        activeRegion === null ||
        activeRegion.rs !== nextRegion.rs ||
        activeRegion.ru !== nextRegion.ru;
      activeRegion = nextRegion;
      if (regionChanged && started && sharedMode) {
        void pollNow();
      }
      return activeRegion;
    },

    setHideAgents(hide: boolean): void {
      if (stopped) return;
      const next = Boolean(hide);
      if (next === hideAgents) return;
      const reEnablingAgents = hideAgents && !next;
      hideAgents = next;
      if (reEnablingAgents) {
        // Reset region cursors so previously server-filtered agent stones are fetched on next poll.
        regionCursors.clear();
        if (started && sharedMode) {
          void pollNow();
        }
      }
      notifyChange();
    },

    getHideAgents(): boolean {
      return hideAgents;
    },

    muteAuthor(rawAuthorId: string): boolean {
      const clean = parseAuthorId(rawAuthorId);
      if (!clean) return false;
      const changed = !mutedAuthors.has(clean);
      mutedAuthors.add(clean);
      if (changed) notifyChange();
      return true;
    },

    unmuteAuthor(rawAuthorId: string): boolean {
      const clean = parseAuthorId(rawAuthorId);
      if (!clean) return false;
      const changed = mutedAuthors.delete(clean);
      if (changed) notifyChange();
      return changed;
    },

    isAuthorMuted(rawAuthorId: string): boolean {
      if (typeof rawAuthorId !== 'string') return false;
      return mutedAuthors.has(rawAuthorId.trim());
    },

    getMutedAuthors(): readonly string[] {
      return [...mutedAuthors];
    },

    isStoneRemoved(objectId: string): boolean {
      return recentlyRemoved.has(objectId);
    },
    isStoneReported(objectId: string): boolean {
      return typeof objectId === 'string' && reported(objectId);
    },

    getVisibleStones(): readonly RemoteEchoStoneRecord[] {
      const out: RemoteEchoStoneRecord[] = [];
      for (const rec of stones.values()) {
        if (isRecordVisible(rec)) out.push(rec);
      }
      return out;
    },

    getStone(objectId: string): RemoteEchoStoneRecord | null {
      if (typeof objectId !== 'string' || !objectId) return null;
      const rec = stones.get(objectId);
      if (!rec || !isRecordVisible(rec)) return null;
      return rec;
    },

    uploadAudio,
    fetchAudio,
    placeStone,
    pollRegion,
    pollNow,
    reportStone,

    status(): SharedEchoStonesStatus {
      let visibleCount = 0;
      for (const rec of stones.values()) {
        if (isRecordVisible(rec)) visibleCount += 1;
      }
      return {
        active: started && !stopped && sharedMode,
        sharedMode,
        ringKey,
        authorId,
        hideAgents,
        activeRegion,
        cachedCount: stones.size,
        visibleCount,
        reportedCount: reportedIds.size,
        mutedAuthorCount: mutedAuthors.size,
        inFlightCount: activeControllers.size,
        online: isOnline(),
      };
    },
  };

  return client;
}

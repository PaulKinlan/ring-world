// Authoritative validation for M4 shared-world Echo-Stones placement, Opus audio uploads,
// and moderation reports (`apps/collector/src/echo-stones/validate.ts`, Refs #193).
// Enforces closed timbre/cadence catalogs matching `@arcward/sim`, finite unit-normalized
// surface normals, wrap-safe 35 m protected zones via `@arcward/core` `deltaPosS`,
// required non-empty accessible transcripts (<= 280 chars, no control chars or `<`/`>`),
// <= 128 KiB audio clips with OggS/EBML magic-byte verification, and `agent:` anti-spoofing.
import { deltaPosS, floorMod, type RingPos, TILE_BASE_M } from '@arcward/core';
import type { Check } from '../lib/validate.ts';
import {
  parseAuthorId,
  parseRegionCoord,
  parseRingKey,
  WORLD_REGION_EDGE_M,
  type WorldAuthorKind,
} from '../routes/world-validate.ts';
import {
  type ProtectedZoneAnchor,
  SHARED_EDIT_PROTECTED_ZONE_M,
} from '../shared-edits/validate.ts';

/** Minimum clearance radius around spawn anchors and landmarks (`35 m`). */
export const ECHO_STONE_PROTECTED_ZONE_M = SHARED_EDIT_PROTECTED_ZONE_M;

/** Maximum JSON body size for Echo-Stone placement or report requests (`16 KiB`). */
export const ECHO_STONE_MAX_BODY_BYTES = 16_384;

/** Maximum binary size of an uploaded Echo-Stone voice clip (`128 KiB`). */
export const ECHO_STONE_MAX_AUDIO_BYTES = 131_072;

/** Maximum accessible transcript length in characters (`280`). */
export const ECHO_STONE_MAX_TRANSCRIPT_LEN = 280;

/** Maximum report reason length in characters (`120`). */
export const ECHO_STONE_MAX_REASON_LEN = 120;

/** Per-author hourly Echo-Stone quotas (`12/hr` human, `4/hr` agent). */
export const ECHO_STONE_HOURLY_LIMIT_HUMAN = 12;
export const ECHO_STONE_HOURLY_LIMIT_AGENT = 4;

/** Distinct reporter networks required to automatically hide an Echo-Stone globally (`>= 3`). */
export const ECHO_STONE_GLOBAL_HIDE_REPORTS = 3;

export const ECHO_STONE_TIMBRES = ['crystal', 'brass', 'basalt', 'reed'] as const;
export type EchoStoneTimbre = (typeof ECHO_STONE_TIMBRES)[number];

export const ECHO_STONE_CADENCES = [
  'beacon',
  'welcome',
  'warning',
  'wonder',
  'farewell',
  'mystery',
] as const;
export type EchoStoneCadence = (typeof ECHO_STONE_CADENCES)[number];

export const ECHO_STONE_AUDIO_CONTENT_TYPES = ['audio/ogg', 'audio/webm'] as const;
export type EchoStoneAudioContentType = (typeof ECHO_STONE_AUDIO_CONTENT_TYPES)[number];

const TIMBRE_SET = new Set<string>(ECHO_STONE_TIMBRES);
const CADENCE_SET = new Set<string>(ECHO_STONE_CADENCES);
const ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,63}$/;
const AGENT_ID_RE =
  /^agent:(?:p_[0-9a-f]{32}|[a-z0-9][a-z0-9_-]{0,23}):[a-zA-Z0-9][a-zA-Z0-9._-]{0,31}$/;
const AUDIO_KEY_RE = /^[0-9a-f]{64}$/;
const INT32_MIN = -0x80000000;
const INT32_MAX = 0x7fffffff;

export type UnitNormal3 = readonly [number, number, number];

export interface ValidatedEchoStoneInput {
  readonly objectId: string;
  readonly rs: number;
  readonly ru: number;
  readonly authorId: string;
  readonly authorKind: WorldAuthorKind;
  readonly timbre: EchoStoneTimbre;
  readonly cadence: EchoStoneCadence;
  readonly pos: RingPos;
  readonly normal: UnitNormal3;
  readonly audioKey: string | null;
  readonly transcript: string;
  readonly createdSimS: number;
}

export interface ValidatedEchoStoneReportInput {
  readonly reporterId: string;
  readonly reason: string;
}

export type AudioValidationResult =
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
    };

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function own(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function normZero(n: number): number {
  return Object.is(n, -0) ? 0 : n;
}

/** Validates an Echo-Stone `objectId` string (1..64 safe identifier chars). */
export function parseEchoObjectId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return ID_RE.test(trimmed) ? trimmed : null;
}

/** Validates a 64-character lowercase hex SHA-256 `audioKey`. */
export function parseEchoAudioKey(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return AUDIO_KEY_RE.test(trimmed) ? trimmed : null;
}

/** Parses and validates a safe `RingPos`. */
export function parseEchoRingPos(raw: unknown): RingPos | null {
  if (!isObj(raw)) return null;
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

/** Parses a finite non-zero 3D surface normal and normalizes it to unit length. */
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

function hasControlOrAngleBracket(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) return true;
    if (code === 0x3c || code === 0x3e) return true; // '<' or '>'
  }
  return false;
}

/**
 * Validates a required accessible Echo-Stone transcript (`1..280` chars, rejecting control
 * characters and `<`/`>`).
 */
export function validateEchoTranscript(raw: unknown): Check<string> {
  if (typeof raw !== 'string') {
    return { ok: false, error: 'transcript must be a non-empty string' };
  }
  if (hasControlOrAngleBracket(raw)) {
    return { ok: false, error: 'transcript must not contain control characters or < / >' };
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { ok: false, error: 'transcript must be non-empty for accessibility' };
  }
  if (trimmed.length > ECHO_STONE_MAX_TRANSCRIPT_LEN) {
    return {
      ok: false,
      error: `transcript exceeds ${ECHO_STONE_MAX_TRANSCRIPT_LEN} characters`,
    };
  }
  return { ok: true, value: trimmed };
}

/** Validates a moderation report reason (`1..120` chars, no control chars or `<`/`>`). */
export function validateReportReason(raw: unknown): Check<string> {
  if (typeof raw !== 'string') {
    return { ok: false, error: 'reason must be a non-empty string' };
  }
  if (hasControlOrAngleBracket(raw)) {
    return { ok: false, error: 'reason must not contain control characters or < / >' };
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { ok: false, error: 'reason must be non-empty' };
  }
  if (trimmed.length > ECHO_STONE_MAX_REASON_LEN) {
    return { ok: false, error: `reason exceeds ${ECHO_STONE_MAX_REASON_LEN} characters` };
  }
  return { ok: true, value: trimmed };
}

/** Computes canonical Level-5 (`2,048 m`) wrap-safe region coordinates `(rs, ru)` for `pos`. */
export function regionForEchoPos(
  pos: Readonly<RingPos>,
  circumferenceM: number,
): { rs: number; ru: number } {
  const safeCirc = Number.isFinite(circumferenceM) && circumferenceM > 0 ? circumferenceM : 262_144;
  const tilesPerRing = safeCirc / TILE_BASE_M;
  const wrappedTs0 =
    Number.isFinite(tilesPerRing) && tilesPerRing > 0 ? floorMod(pos.ts0, tilesPerRing) : 0;
  const rawS = wrappedTs0 * TILE_BASE_M + pos.s;
  const absS = Number.isFinite(rawS) ? floorMod(rawS, safeCirc) : 0;
  const regionsAround = Math.max(1, Math.round(safeCirc / WORLD_REGION_EDGE_M));
  const rs = normZero(floorMod(Math.floor(absS / WORLD_REGION_EDGE_M), regionsAround));
  const ru = normZero(Math.floor(pos.u / WORLD_REGION_EDGE_M));
  return { rs, ru };
}

/**
 * Checks whether `pos` violates any 35 m protected spawn/landmark zone using wrap-safe
 * `deltaPosS` across `s = 0 / C`. Returns the first violated anchor, or `null` if clear.
 */
export function checkEchoProtectedZones(
  pos: Readonly<RingPos>,
  circumferenceM: number,
  zones: readonly ProtectedZoneAnchor[],
): ProtectedZoneAnchor | null {
  if (!zones || zones.length === 0) return null;
  const C = Number.isFinite(circumferenceM) && circumferenceM > 0 ? circumferenceM : 262_144;
  for (const zone of zones) {
    if (!zone?.pos) continue;
    const minRadius =
      typeof zone.radiusM === 'number' && Number.isFinite(zone.radiusM) && zone.radiusM > 0
        ? Math.max(ECHO_STONE_PROTECTED_ZONE_M, zone.radiusM)
        : ECHO_STONE_PROTECTED_ZONE_M;
    const ds = deltaPosS(zone.pos, pos, C);
    const du = pos.u - zone.pos.u;
    const dist2D = Math.hypot(ds, du);
    if (Number.isFinite(dist2D) && dist2D < minRadius) {
      return zone;
    }
  }
  return null;
}

/**
 * Validates Content-Type (`audio/ogg` or `audio/webm`), `<= 128 KiB` byte length,
 * and container magic bytes (`OggS` `4f 67 67 53` or EBML `1a 45 df a3`).
 */
export function validateEchoAudioPayload(
  contentTypeHeader: string | null | undefined,
  bytes: Uint8Array,
): AudioValidationResult {
  const baseType = (contentTypeHeader ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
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
    // Ogg container magic: "OggS" (0x4f 0x67 0x67 0x53)
    if (b0 !== 0x4f || b1 !== 0x67 || b2 !== 0x67 || b3 !== 0x53) {
      return {
        ok: false,
        status: 415,
        code: 'unsupported_media_type',
        error: 'audio/ogg payload failed OggS magic-byte verification',
      };
    }
  } else {
    // WebM/Matroska EBML header magic: 0x1a 0x45 0xdf 0xa3
    if (b0 !== 0x1a || b1 !== 0x45 || b2 !== 0xdf || b3 !== 0xa3) {
      return {
        ok: false,
        status: 415,
        code: 'unsupported_media_type',
        error: 'audio/webm payload failed EBML magic-byte verification',
      };
    }
  }

  return { ok: true, contentType: baseType, byteLength: bytes.byteLength };
}

/** Validates an incoming Echo-Stone placement JSON payload. */
export function checkEchoStonePlaceInput(
  raw: unknown,
  circumferenceM = 262_144,
): Check<ValidatedEchoStoneInput> {
  if (!isObj(raw)) return { ok: false, error: 'body must be a JSON object' };

  const objectId = parseEchoObjectId(own(raw, 'objectId'));
  if (!objectId) return { ok: false, error: 'invalid objectId' };

  const authorKind = own(raw, 'authorKind');
  if (authorKind !== 'human' && authorKind !== 'agent') {
    return { ok: false, error: 'authorKind must be "human" or "agent"' };
  }
  const authorId = parseAuthorId(own(raw, 'authorId'));
  if (!authorId) return { ok: false, error: 'invalid authorId' };
  if (authorKind === 'agent') {
    if (!AGENT_ID_RE.test(authorId)) {
      return { ok: false, error: 'agent authorId must match agent:<provider>:<name>' };
    }
  } else if (authorId.toLowerCase().startsWith('agent:')) {
    return { ok: false, error: 'human authorId must not use reserved agent: prefix' };
  }

  const timbre = own(raw, 'timbre');
  if (typeof timbre !== 'string' || !TIMBRE_SET.has(timbre)) {
    return { ok: false, error: 'timbre must be crystal, brass, basalt, or reed' };
  }
  const cadence = own(raw, 'cadence');
  if (typeof cadence !== 'string' || !CADENCE_SET.has(cadence)) {
    return {
      ok: false,
      error: 'cadence must be beacon, welcome, warning, wonder, farewell, or mystery',
    };
  }

  const pos = parseEchoRingPos(own(raw, 'pos'));
  if (!pos) return { ok: false, error: 'invalid pos' };

  const normal = parseUnitNormal3(own(raw, 'normal'));
  if (!normal) return { ok: false, error: 'normal must be a finite non-zero 3D vector' };

  const rawAudioKey = own(raw, 'audioKey');
  let audioKey: string | null = null;
  if (rawAudioKey !== undefined && rawAudioKey !== null) {
    const parsedKey = parseEchoAudioKey(rawAudioKey);
    if (!parsedKey) {
      return { ok: false, error: 'audioKey must be a 64-char lowercase hex SHA-256 digest' };
    }
    audioKey = parsedKey;
  }

  const transcriptCheck = validateEchoTranscript(own(raw, 'transcript'));
  if (!transcriptCheck.ok) return transcriptCheck;

  const rawSimS = own(raw, 'createdSimS');
  const createdSimS = rawSimS === undefined ? 0 : rawSimS;
  if (
    typeof createdSimS !== 'number' ||
    !Number.isFinite(createdSimS) ||
    createdSimS < 0 ||
    createdSimS > 1e12
  ) {
    return { ok: false, error: 'createdSimS must be a finite non-negative number' };
  }

  // Derive Level-5 2,048 m region coordinates authoritatively from `pos` so clients
  // cannot spoof a stone into a different region index.
  const { rs, ru } = regionForEchoPos(pos, circumferenceM);

  return {
    ok: true,
    value: {
      objectId,
      rs,
      ru,
      authorId,
      authorKind,
      timbre: timbre as EchoStoneTimbre,
      cadence: cadence as EchoStoneCadence,
      pos,
      normal,
      audioKey,
      transcript: transcriptCheck.value,
      createdSimS: normZero(createdSimS),
    },
  };
}

/** Validates an incoming Echo-Stone moderation report JSON payload. */
export function checkEchoStoneReportInput(raw: unknown): Check<ValidatedEchoStoneReportInput> {
  if (!isObj(raw)) return { ok: false, error: 'body must be a JSON object' };
  const reporterId = parseAuthorId(own(raw, 'reporterId'));
  if (!reporterId) return { ok: false, error: 'invalid reporterId' };
  const reasonCheck = validateReportReason(own(raw, 'reason'));
  if (!reasonCheck.ok) return reasonCheck;
  return { ok: true, value: { reporterId, reason: reasonCheck.value } };
}

export { type ProtectedZoneAnchor, parseAuthorId, parseRegionCoord, parseRingKey };

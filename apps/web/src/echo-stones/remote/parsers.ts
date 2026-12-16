import type { EchoCadence, EchoTimbre } from '@arcward/audio';
import { obs } from '@arcward/obs';
import {
  CADENCE_SET,
  DEFAULT_UP_NORMAL,
  ECHO_STONE_MAX_LIMIT,
  ECHO_STONE_MAX_TRANSCRIPT_LEN,
  type ParsedRegionEchoStonesPage,
  type RemoteEchoStoneRecord,
  TIMBRE_SET,
} from './types.ts';
import {
  isBoundedRegionCoord,
  isPlainObject,
  isValidEchoAudioKey,
  isValidEchoObjectId,
  isValidEchoRingKey,
  normZero,
  own,
  parseAuthorId,
  parseRingPos,
  parseUnitNormal3,
  sanitizeEchoTextField,
} from './validators.ts';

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

export function safeObsCount(name: string, n: number): void {
  try {
    obs.count(name, n);
  } catch {
    // Isolate telemetry errors.
  }
}

export function extractServerError(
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

export async function safeReadJson(res: Response): Promise<unknown> {
  try {
    return await res.json();
  } catch {
    return null;
  }
}

export function toUint8Array(input: Uint8Array | ArrayBuffer): Uint8Array | null {
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  return null;
}

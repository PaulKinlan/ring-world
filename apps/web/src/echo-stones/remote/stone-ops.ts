import { jsonHeadersWithRingSpec } from '../../shared-world/ring-spec-header.ts';
import {
  extractServerError,
  parseRegionEchoStonesResponse,
  parseRemoteEchoStoneRecord,
  safeObsCount,
  safeReadJson,
} from './parsers.ts';
import {
  CADENCE_SET,
  DEFAULT_ECHO_REPORT_REASON,
  DEFAULT_UP_NORMAL,
  ECHO_STONE_MAX_LIMIT,
  ECHO_STONE_MAX_REASON_LEN,
  ECHO_STONE_MAX_TRANSCRIPT_LEN,
  type EchoStoneAuthorKind,
  type PlaceRemoteEchoStoneResult,
  type PollRegionEchoStonesResult,
  type RemoteClientHost,
  type RemoteEchoStonePlaceInput,
  type ReportRemoteEchoStoneResult,
  TIMBRE_SET,
} from './types.ts';
import {
  isBoundedRegionCoord,
  isPlainObject,
  isValidEchoAudioKey,
  isValidEchoObjectId,
  normZero,
  own,
  parseAuthorId,
  parseRingPos,
  parseUnitNormal3,
  regionKey,
  sanitizeEchoTextField,
} from './validators.ts';

const AGENT_ID_RE = /^agent:[a-z0-9][a-z0-9_-]{0,23}:[a-z0-9][a-z0-9._-]{0,31}$/;

export async function executePollRegion(
  host: RemoteClientHost,
  rs: number,
  ru: number,
  pollOpts?: { readonly limit?: number },
): Promise<PollRegionEchoStonesResult> {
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
  if (!host.getSharedMode()) {
    return {
      ok: false,
      status: 0,
      rs: safeRs,
      ru: safeRu,
      code: 'disabled_untouched_world',
      error: 'remote echo-stones sync is disabled on untouched worlds',
    };
  }
  if (!host.canNetwork()) {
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
  const since = host.cache.cursors.get(rKey) ?? 0;
  const rawLimit = pollOpts?.limit ?? host.defaultLimit;
  const limit =
    typeof rawLimit === 'number' && Number.isSafeInteger(rawLimit) && rawLimit > 0
      ? Math.min(ECHO_STONE_MAX_LIMIT, rawLimit)
      : host.defaultLimit;

  const params = new URLSearchParams();
  params.set('since', String(since));
  const removedSince = host.cache.removalCursors.get(rKey) ?? 0;
  params.set('removedSince', String(removedSince));
  params.set('limit', String(limit));
  const hideAgents = host.getHideAgents();
  if (hideAgents) {
    params.set('hideAgents', '1');
  }

  const genAtStart = host.getRingGen();
  const keyAtStart = host.getRingKey();
  const url = `${host.baseEchoUrl()}/${safeRs}/${safeRu}?${params.toString()}`;
  const outcome = await host.trackedFetch(url, {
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
  if (host.isStopped() || genAtStart !== host.getRingGen() || keyAtStart !== host.getRingKey()) {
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
      retryAfter: res.headers?.get?.('Retry-After'),
      code: err.code,
      error: err.error,
    };
  }

  const rawBody = await safeReadJson(res);
  const page = parseRegionEchoStonesResponse(rawBody);
  if (
    !page ||
    host.isStopped() ||
    genAtStart !== host.getRingGen() ||
    page.ringKey !== host.getRingKey() ||
    page.rs !== safeRs ||
    page.ru !== safeRu ||
    removedSince !== (host.cache.removalCursors.get(rKey) ?? 0)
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

  const { nextCursor, addedVisible } = host.cache.apply(rKey, page, host.isRecordVisible);
  if (addedVisible > 0) {
    safeObsCount('echo_stones.remote.synced', addedVisible);
  }
  if (addedVisible > 0 || page.removedIds.length > 0) host.notifyChange();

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
}

export async function executePlaceStone(
  host: RemoteClientHost,
  input: RemoteEchoStonePlaceInput,
): Promise<PlaceRemoteEchoStoneResult> {
  if (!isPlainObject(input as unknown)) {
    return { ok: false, status: 400, code: 'invalid_input', error: 'invalid placement payload' };
  }
  if (!isValidEchoObjectId(input.objectId)) {
    return { ok: false, status: 400, code: 'invalid_input', error: 'invalid objectId' };
  }
  const effectiveAuthorId = parseAuthorId(input.authorId ?? host.authorId);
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

  if (!host.getSharedMode()) {
    return {
      ok: false,
      status: 0,
      code: 'disabled_untouched_world',
      error: 'remote echo-stones placement is disabled on untouched worlds',
    };
  }
  if (!host.canNetwork()) {
    return {
      ok: false,
      status: 0,
      code: 'offline_or_inactive',
      error: 'network sync unavailable',
    };
  }

  const genAtStart = host.getRingGen();
  const keyAtStart = host.getRingKey();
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

  const outcome = await host.trackedFetch(host.baseEchoUrl(), {
    method: 'POST',
    headers: jsonHeadersWithRingSpec(host.getRingSpecHeader()),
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

  if (
    !host.isStopped() &&
    genAtStart === host.getRingGen() &&
    keyAtStart === host.getRingKey() &&
    stone
  ) {
    if (host.cache.put(stone) && host.isRecordVisible(stone)) {
      host.notifyChange();
    }
  }

  return {
    ok: true,
    status: res.status,
    duplicate,
    seq,
    stone,
  };
}

export async function executeReportStone(
  host: RemoteClientHost,
  objectId: string,
  reason?: string,
): Promise<ReportRemoteEchoStoneResult> {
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
  const newlyHidden = !host.reportedIds.has(objectId);
  host.reportedIds.add(objectId);
  const hadCached = host.cache.stones.delete(objectId);
  if (newlyHidden || hadCached) {
    host.notifyChange();
  }

  if (!host.getSharedMode()) {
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

  if (!host.canNetwork()) {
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

  const url = `${host.baseEchoUrl()}/${encodeURIComponent(objectId)}/report`;
  const outcome = await host.trackedFetch(url, {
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
    typeof rawCount === 'number' && Number.isSafeInteger(rawCount) && rawCount >= 0 ? rawCount : 1;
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
}

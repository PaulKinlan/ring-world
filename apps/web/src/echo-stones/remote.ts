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
import type { RingPos } from '@arcward/core';
import { obs } from '@arcward/obs';
import { EchoRegionCache, type RemoteEchoStoneRecord } from './region-cache.ts';
import { executeFetchEchoAudio, executeUploadEchoAudio } from './remote/audio-ops.ts';
import { executePlaceStone, executePollRegion, executeReportStone } from './remote/stone-ops.ts';
import {
  DEFAULT_ECHO_AUTHOR_ID,
  ECHO_STONE_BORDER_MARGIN_M,
  ECHO_STONE_DEFAULT_LIMIT,
  ECHO_STONE_DEFAULT_POLL_MS,
  ECHO_STONE_MAX_LIMIT,
  ECHO_STONE_MAX_POLL_MS,
  ECHO_STONES_ENDPOINT_PREFIX,
  type EchoStoneRegionCoord,
  type PollRegionEchoStonesResult,
  type RemoteClientHost,
  type SharedEchoStonesClient,
  type SharedEchoStonesClientOptions,
  type SharedEchoStonesStatus,
  type TrackedFetchResult,
} from './remote/types.ts';
import {
  isValidEchoRingKey,
  normalizeOrigin,
  parseAuthorId,
  parseRingPos,
  regionForEchoPos,
  regionsNearEchoPos,
} from './remote/validators.ts';
import { isReported, onReportsChanged } from './report-visibility.ts';

export { parseRegionEchoStonesResponse, parseRemoteEchoStoneRecord } from './remote/parsers.ts';
export {
  DEFAULT_ECHO_AUTHOR_ID,
  DEFAULT_ECHO_REPORT_REASON,
  ECHO_STONE_AUDIO_CONTENT_TYPES,
  ECHO_STONE_BORDER_MARGIN_M,
  ECHO_STONE_DEFAULT_LIMIT,
  ECHO_STONE_DEFAULT_POLL_MS,
  ECHO_STONE_MAX_AUDIO_BYTES,
  ECHO_STONE_MAX_CACHED_STONES,
  ECHO_STONE_MAX_LIMIT,
  ECHO_STONE_MAX_POLL_MS,
  ECHO_STONE_MAX_REASON_LEN,
  ECHO_STONE_MAX_REGION_COORD,
  ECHO_STONE_MAX_TRANSCRIPT_LEN,
  ECHO_STONE_REGION_EDGE_M,
  ECHO_STONES_ENDPOINT_PREFIX,
  type EchoAudioStorageKind,
  type EchoStoneAudioContentType,
  type EchoStoneAuthorKind,
  type EchoStoneRegionCoord,
  type FetchEchoAudioResult,
  type ParsedRegionEchoStonesPage,
  type PlaceRemoteEchoStoneResult,
  type PollRegionEchoStonesResult,
  type RemoteEchoStonePlaceInput,
  type RemoteEchoStoneRecord,
  type ReportRemoteEchoStoneResult,
  type SharedEchoStonesClient,
  type SharedEchoStonesClientOptions,
  type SharedEchoStonesStatus,
  type UnitNormal3,
  type UploadEchoAudioResult,
} from './remote/types.ts';
export {
  detectSharedEchoWorld,
  isSharedWorldPathname,
  isValidEchoAudioKey,
  isValidEchoObjectId,
  isValidEchoRingKey,
  regionForEchoPos,
  regionsNearEchoPos,
  sanitizeEchoTextField,
  validateClientEchoAudio,
} from './remote/validators.ts';

/** Shared echo stones sync client (`/_/w/:ringKey/echo-stones`); silent unless `sharedMode`. */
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
  let ringSpecHeader = typeof safeOpts.ringSpecHeader === 'string' ? safeOpts.ringSpecHeader : '';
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
  let offRefresh: (() => void) | undefined;

  const cache = new EchoRegionCache();
  const { stones, cursors: regionCursors, recentlyRemoved } = cache;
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
    offRefresh?.();
    offRefresh = undefined;
  };

  const trackedFetch = async (url: string, init: RequestInit): Promise<TrackedFetchResult> => {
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

  const baseEchoUrl = (): string =>
    `${origin}${ECHO_STONES_ENDPOINT_PREFIX}${encodeURIComponent(ringKey)}/echo-stones`;

  const host: RemoteClientHost = {
    authorId,
    defaultLimit,
    cache,
    reportedIds,
    getRingKey: () => ringKey,
    getRingSpecHeader: () => ringSpecHeader,
    getSharedMode: () => sharedMode,
    getHideAgents: () => hideAgents,
    isStopped: () => stopped,
    getRingGen: () => ringGen,
    canNetwork,
    trackedFetch,
    baseEchoUrl,
    isRecordVisible,
    notifyChange,
  };

  const pollRegion = (
    rs: number,
    ru: number,
    pollOpts?: { readonly limit?: number },
  ): Promise<PollRegionEchoStonesResult> => executePollRegion(host, rs, ru, pollOpts);

  const regions = () =>
    lastPos
      ? regionsNearEchoPos(lastPos, circumferenceM, borderMarginM)
      : activeRegion
        ? [activeRegion]
        : [];

  const pollNow = async (): Promise<PollRegionEchoStonesResult[]> => {
    if (!canNetwork() || polling) return [];
    if (doc?.visibilityState === 'hidden') return [];
    const targets = regions();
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

  const schedulePolling = async (): Promise<void> => {
    clearPollTimer();
    if (!started || stopped || !sharedMode || pollIntervalMs <= 0) return;
    // Echo is part of bare boot. Never load the shared-world chunk on /r/.
    const generation = ringGen;
    const { regionRefresh, readFailure } = await import('../shared-world/region-refresh.ts');
    if (stopped || generation !== ringGen) return;
    offRefresh = regionRefresh.register({
      store: 'echo',
      interval: pollIntervalMs,
      ring: () => ringKey,
      targets: regions,
      pull: async ({ rs, ru }) => {
        if (doc?.visibilityState === 'hidden' || !canNetwork()) return;
        const page = await pollRegion(rs, ru);
        if (!page.ok) return readFailure(page.status, page.retryAfter);
        return { hasMore: page.stones.length >= defaultLimit && page.nextSeq > page.since };
      },
    });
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

  return {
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
      void schedulePolling().catch((err) => obs.error(err, { kind: 'echo_stones.refresh' }));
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

    setRingSpecHeader(header: string): void {
      ringSpecHeader = typeof header === 'string' ? header : '';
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
      cache.clear();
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
        void schedulePolling().catch((err) => obs.error(err, { kind: 'echo_stones.refresh' }));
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

    uploadAudio: (bytes, contentType) => executeUploadEchoAudio(host, bytes, contentType),
    fetchAudio: (audioKey) => executeFetchEchoAudio(host, audioKey),
    placeStone: (input) => executePlaceStone(host, input),
    pollRegion,
    pollNow,
    reportStone: (objectId, reason) => executeReportStone(host, objectId, reason),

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
}

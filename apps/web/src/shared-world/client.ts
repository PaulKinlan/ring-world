// Phase-1 shared-world async HTTP sync client:
//   - Cursor-based `GET /_/w/:ringKey/region/:rs/:ru?since=&limit=&hideAgents=1` polling
//   - Bounded idempotent `clientOpId` retry queue to `POST /_/w/:ringKey/ops`
//   - Strict zero-network guarantee on untouched `/r/` worlds unless explicitly opted in
//   - Human-sovereignty `hideAgents` filter + offline/visibility pause + clean teardown
import type { RingPos } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { NetWorkerOutMessage } from '../live-presence/net-protocol.ts';
import {
  acquireSharedNetWorkerHost,
  type NetWorkerHost,
} from '../live-presence/net-worker-host.ts';
import { FALLBACK_MS, ReadCursors, regionRefresh } from './region-refresh.ts';
import {
  addBoundedSet,
  classifySharedWorldStrip,
  isBoundedRegionCoord,
  neighborRegionCoords,
  normalizeSharedWorldGenerator,
  regionCoordForPos,
  regionKey,
  resolveSharedWorldOptionBPairCount,
  SHARED_WORLD_ENDPOINT_PREFIX,
  SHARED_WORLD_MAX_PENDING_OPS_LIMIT,
  type SharedWorldAckOp,
  type SharedWorldHabitatMetadata,
  type SharedWorldOpKind,
  type SharedWorldOpRecord,
  type SharedWorldOpSubmission,
  type SharedWorldRegionCoord,
  type SharedWorldRegionHandoffEvent,
  type SharedWorldRejectedOp,
  type SharedWorldStripClassification,
  type SharedWorldSyncStatus,
  type SharedWorldSyncTelemetry,
} from './types.ts';

export type { SharedWorldAckOp, SharedWorldRejectedOp };

const MIN_POLL_INTERVAL_MS = 1_000;
const MAX_POLL_INTERVAL_MS = 300_000;
const DEFAULT_PAGE_LIMIT = 100;
const DEFAULT_MAX_PAGES_PER_PULL = 10;
const DEFAULT_MAX_PENDING_OPS = 128;
const DEFAULT_MAX_ATTEMPTS = 8;
const DEFAULT_BASE_BACKOFF_MS = 1_000;
const MAX_BACKOFF_MS = 60_000;
const DEFAULT_MAX_TRACKED_CURSORS = 64;
const MAX_HANDOFF_RESYNC_PASSES = 2;
const MAX_SEEN_IDS = 10_000;

const addBounded = <T>(set: Set<T>, value: T): void => addBoundedSet(set, value, MAX_SEEN_IDS);

export interface SharedWorldSyncClientOptions {
  /** Base origin for collector API calls. Default `location.origin` (or `''` for relative URLs). */
  readonly origin?: string;
  /** Initial canonical ring key (e.g. `amber-hollow`). */
  readonly ringKey?: string;
  /** Ring circumference in metres for Level-5 `2,048 m` region wrapping. */
  readonly circumferenceM?: number;
  /** Worldgen generator slug (e.g. `ring-v1`, `oneill-banded-v1`, `sea-stacks-v1`, ...). */
  readonly generator?: string;
  /** Habitat end-wall topology (`rim` open ring vs `caps` O'Neill cylinder). */
  readonly ends?: 'rim' | 'caps';
  /** Optional O'Neill Option B band count (even `6`, odd `3`, or omitted for `oneill-banded-v1`). */
  readonly bands?: number;
  /** True when the session is on a `/w/<ring>` shared world. Default `false` (strict `/r/` silence). */
  readonly sharedMode?: boolean;
  /** Explicit opt-in allowing sync on `/r/` worlds (tests / preview tooling). Default `false`. */
  readonly allowOnUntouched?: boolean;
  /** Initial human-sovereignty toggle hiding AI explorer ops (`hideAgents=1`). Default `false`. */
  readonly hideAgents?: boolean;
  /** Disconnected fallback cadence in ms (`1s..300s`, default 60 s); 0 for page-managed workers. */
  readonly pollIntervalMs?: number;
  /** Page size per region GET (`1..200`). Default `100`. */
  readonly pageLimit?: number;
  /** Maximum pages drained per region pull to bound work. Default `10`. */
  readonly maxPagesPerPull?: number;
  /** Maximum queued outgoing ops retained in memory. Default `128`. */
  readonly maxPendingOps?: number;
  /** Maximum retry attempts per op on transient network/5xx/429 failures. Default `8`. */
  readonly maxAttempts?: number;
  /** Base exponential backoff delay in ms for retries. Default `1000`. */
  readonly baseBackoffMs?: number;
  /** Maximum tracked region cursors retained in memory (`4..512`, never evicting active regions). Default `64`. */
  readonly maxTrackedCursors?: number;
  /** When true (default), crossing into a new region or border margin immediately pulls new regions. */
  readonly eagerHandoffSync?: boolean;
  /** Injectable `fetch` implementation (tests). Default `globalThis.fetch`. */
  readonly fetchFn?: typeof fetch;
  /** Injectable wall clock in ms (tests). Default `Date.now`. */
  readonly now?: () => number;
  /** Optional `Document` for `visibilitychange` pause/resume. */
  readonly doc?: Pick<
    Document,
    'visibilityState' | 'addEventListener' | 'removeEventListener'
  > | null;
  /** Optional `Window` for `online`/`offline` listeners. */
  readonly win?: Pick<Window, 'addEventListener' | 'removeEventListener'> | null;
  /** Optional `Navigator` for `onLine` checks. */
  readonly nav?: Pick<Navigator, 'onLine'> | null;
  /** Optional position sampler invoked before each sync pass to keep active `(rs, ru)` current. */
  readonly readPos?: () => Readonly<RingPos> | null | undefined;
  /** Called whenever a queued outgoing op is permanently rejected, retry-exhausted, or evicted. */
  readonly onOpRejected?: (info: SharedWorldRejectedOp) => void;
  /** Called whenever a queued outgoing op is acknowledged by the collector. */
  readonly onOpAck?: (info: SharedWorldAckOp) => void;
  /** Called whenever the explorer crosses into a new region or border-adjacent region. */
  readonly onRegionHandoff?: (event: SharedWorldRegionHandoffEvent) => void;
  /** Called whenever client status changes. */
  readonly onStatusChange?: (status: SharedWorldSyncStatus) => void;
  /** Offload HTTP polling & JSON parsing to the dedicated `net` Web Worker in browsers (default `true`). */
  readonly useWorker?: boolean;
  /** Optional `NetWorkerHost` injection for deterministic worker tests. */
  readonly netHost?: NetWorkerHost | null;
}

interface PendingOpEntry {
  readonly ringKey: string;
  readonly op: SharedWorldOpSubmission;
  attempts: number;
  nextAttemptMs: number;
}

function safeCall(fn: (() => void) | null | undefined): void {
  if (typeof fn !== 'function') return;
  try {
    fn();
  } catch {
    // Isolate listener / teardown throws.
  }
}

function safeObsCount(name: string, value: number): void {
  try {
    obs.count(name, value);
  } catch {
    // Never let telemetry failures disrupt world sync.
  }
}

function clampInt(raw: number | undefined, fallback: number, min: number, max: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(raw)));
}

function normalizeOrigin(raw: string | undefined): string {
  if (typeof raw === 'string') {
    const trimmed = raw.trim().replace(/\/+$/, '');
    if (!trimmed || trimmed === 'null') return '';
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return parsed.origin;
    } catch {
      // Reject non-http(s) origin strings.
    }
    return '';
  }
  try {
    const origin = globalThis.location?.origin;
    if (typeof origin === 'string' && origin !== 'null') {
      const parsed = new URL(origin);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return parsed.origin;
    }
  } catch {
    return '';
  }
  return '';
}

function parseRetryAfterMs(headerVal: string | null, nowMs: number): number | null {
  if (!headerVal) return null;
  const trimmed = headerVal.trim();
  if (!trimmed) return null;
  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    const secs = Number(trimmed);
    if (Number.isFinite(secs) && secs >= 0) {
      return Math.min(MAX_BACKOFF_MS, Math.round(secs * 1_000));
    }
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    return Math.max(0, Math.min(MAX_BACKOFF_MS, dateMs - nowMs));
  }
  return null;
}

function isPermanentRejection(status: number): boolean {
  return (
    status === 400 ||
    status === 401 ||
    status === 403 ||
    status === 404 ||
    status === 405 ||
    status === 409 ||
    status === 413 ||
    status === 415 ||
    status === 422
  );
}

function own(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function isValidRemoteOp(raw: unknown): raw is SharedWorldOpRecord {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return false;
  const r = raw as Record<string, unknown>;
  const seq = own(r, 'seq');
  const ringKey = own(r, 'ringKey');
  const rs = own(r, 'rs');
  const ru = own(r, 'ru');
  const kind = own(r, 'kind');
  const action = own(r, 'action');
  const entityId = own(r, 'entityId');
  const clientOpId = own(r, 'clientOpId');
  const authorId = own(r, 'authorId');
  const authorKind = own(r, 'authorKind');
  const simTimeS = own(r, 'simTimeS');
  const createdAt = own(r, 'createdAt');
  const payload = own(r, 'payload');
  return (
    typeof seq === 'number' &&
    Number.isSafeInteger(seq) &&
    seq >= 1 &&
    typeof ringKey === 'string' &&
    ringKey.length > 0 &&
    isBoundedRegionCoord(rs) &&
    isBoundedRegionCoord(ru) &&
    (kind === 'cairn' || kind === 'echo-stone' || kind === 'marking' || kind === 'craft-ghost') &&
    typeof action === 'string' &&
    action.length > 0 &&
    typeof entityId === 'string' &&
    entityId.length > 0 &&
    typeof clientOpId === 'string' &&
    clientOpId.length > 0 &&
    typeof authorId === 'string' &&
    authorId.length > 0 &&
    (authorKind === 'human' || authorKind === 'agent') &&
    typeof simTimeS === 'number' &&
    Number.isFinite(simTimeS) &&
    typeof createdAt === 'number' &&
    Number.isFinite(createdAt) &&
    typeof payload === 'object' &&
    payload !== null &&
    !Array.isArray(payload)
  );
}

export type RemoteOpListener = (op: SharedWorldOpRecord) => void;
export type OpAckListener = (info: SharedWorldAckOp) => void;
export type OpRejectedListener = (info: SharedWorldRejectedOp) => void;
export type RegionHandoffListener = (event: SharedWorldRegionHandoffEvent) => void;

export class SharedWorldSyncClient {
  readonly #origin: string;
  readonly #allowOnUntouched: boolean;
  readonly #pollIntervalMs: number;
  readonly #pageLimit: number;
  readonly #maxPagesPerPull: number;
  readonly #maxPendingOps: number;
  readonly #maxAttempts: number;
  readonly #baseBackoffMs: number;
  readonly #maxTrackedCursors: number;
  readonly #eagerHandoffSync: boolean;
  readonly #fetchFn: typeof fetch | null;
  readonly #now: () => number;
  readonly #doc: Pick<
    Document,
    'visibilityState' | 'addEventListener' | 'removeEventListener'
  > | null;
  readonly #win: Pick<Window, 'addEventListener' | 'removeEventListener'> | null;
  readonly #nav: Pick<Navigator, 'onLine'> | null;
  readonly #readPos?: () => Readonly<RingPos> | null | undefined;
  readonly #onOpRejected?: (info: SharedWorldRejectedOp) => void;
  readonly #onOpAck?: (info: SharedWorldAckOp) => void;
  readonly #onRegionHandoff?: (event: SharedWorldRegionHandoffEvent) => void;
  readonly #onStatusChange?: (status: SharedWorldSyncStatus) => void;
  readonly #allowWorker: boolean;
  readonly #injectedNetHost: NetWorkerHost | null;
  #netHost: NetWorkerHost | null = null;
  #netClientId = 0;
  #unsubNetHost: (() => void) | null = null;
  #nextReqId = 1;
  readonly #pendingReplies = new Map<number, (result: unknown) => void>();

  #ringKey: string;
  #circumferenceM: number;
  #generator: string;
  #ends: 'rim' | 'caps';
  #bands: number | undefined;
  #sharedMode: boolean;
  #hideAgents: boolean;
  #activePos: RingPos | null = null;
  #activeRegions: SharedWorldRegionCoord[] = [];
  #started = false;
  #stopped = false;
  #offRefresh?: () => void;
  #flushing = false;
  #inFlight: PendingOpEntry | null = null;
  #pulling = false;
  #pendingHandoffResync = false;
  #appliedCount = 0;
  #sentCount = 0;
  #handoffCount = 0;
  #retryCount = 0;
  #rejectedCount = 0;
  #exhaustedCount = 0;
  #evictedCount = 0;
  #lastRetryDelayMs = 0;
  #pullConsecutiveFailures = 0;
  #pullRetryCount = 0;
  #lastPullBackoffMs = 0;
  #nextPullAllowedMs = 0;
  #lastError: string | null = null;

  readonly #cursors = new ReadCursors();
  readonly #seenClientOpIds = new Set<string>();
  readonly #seenSeqs = new Set<number>();
  readonly #seenLifecycleEvents = new WeakSet<Event>();
  readonly #pending: PendingOpEntry[] = [];
  readonly #listeners = new Set<RemoteOpListener>();
  readonly #ackListeners = new Set<OpAckListener>();
  readonly #rejectedListeners = new Set<OpRejectedListener>();
  readonly #handoffListeners = new Set<RegionHandoffListener>();

  readonly #onVisibilityChange = (ev?: Event): void => {
    if (this.#stopped || this.#dedupeLifecycleEvent(ev)) return;
    if (this.#netHost) {
      this.#netHost.post({
        type: 'sw:visibility',
        id: this.#netClientId,
        hidden: this.#doc?.visibilityState === 'hidden',
      });
      return;
    }
    if (this.#doc?.visibilityState === 'visible') {
      void this.syncNow();
    }
  };

  readonly #onOnline = (ev?: Event): void => {
    if (this.#stopped || this.#dedupeLifecycleEvent(ev)) return;
    if (this.#netHost) {
      this.#netHost.post({ type: 'sw:online', id: this.#netClientId, online: true });
      return;
    }
    // Reset both outgoing op & region-pull retry backoffs immediately when connectivity returns.
    const t = this.#now();
    for (const item of this.#pending) item.nextAttemptMs = t;
    this.#pullConsecutiveFailures = 0;
    this.#lastPullBackoffMs = 0;
    this.#nextPullAllowedMs = 0;
    this.#emitStatus();
    void this.syncNow();
  };

  readonly #onOffline = (ev?: Event): void => {
    if (this.#stopped || this.#dedupeLifecycleEvent(ev)) return;
    if (this.#netHost) {
      this.#netHost.post({ type: 'sw:online', id: this.#netClientId, online: false });
      return;
    }
    this.#emitStatus();
  };

  constructor(opts: SharedWorldSyncClientOptions = {}) {
    const safeOpts: SharedWorldSyncClientOptions =
      opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
    this.#origin = normalizeOrigin(safeOpts.origin);
    this.#ringKey =
      typeof safeOpts.ringKey === 'string' ? safeOpts.ringKey.trim().toLowerCase() : '';
    this.#circumferenceM =
      typeof safeOpts.circumferenceM === 'number' &&
      Number.isFinite(safeOpts.circumferenceM) &&
      safeOpts.circumferenceM > 0
        ? safeOpts.circumferenceM
        : 0;
    this.#generator = normalizeSharedWorldGenerator(safeOpts.generator);
    this.#ends = safeOpts.ends === 'caps' ? 'caps' : 'rim';
    this.#bands =
      typeof safeOpts.bands === 'number' && Number.isFinite(safeOpts.bands) && safeOpts.bands >= 1
        ? Math.floor(safeOpts.bands)
        : undefined;
    this.#sharedMode = Boolean(safeOpts.sharedMode);
    this.#allowOnUntouched = Boolean(safeOpts.allowOnUntouched);
    this.#hideAgents = Boolean(safeOpts.hideAgents);
    this.#pollIntervalMs =
      safeOpts.pollIntervalMs === 0
        ? 0
        : clampInt(
            safeOpts.pollIntervalMs,
            FALLBACK_MS,
            MIN_POLL_INTERVAL_MS,
            MAX_POLL_INTERVAL_MS,
          );
    this.#pageLimit = clampInt(safeOpts.pageLimit, DEFAULT_PAGE_LIMIT, 1, 200);
    this.#maxPagesPerPull = clampInt(safeOpts.maxPagesPerPull, DEFAULT_MAX_PAGES_PER_PULL, 1, 50);
    this.#maxPendingOps = clampInt(
      safeOpts.maxPendingOps,
      DEFAULT_MAX_PENDING_OPS,
      1,
      SHARED_WORLD_MAX_PENDING_OPS_LIMIT,
    );
    this.#maxAttempts = clampInt(safeOpts.maxAttempts, DEFAULT_MAX_ATTEMPTS, 1, 32);
    this.#baseBackoffMs = clampInt(
      safeOpts.baseBackoffMs,
      DEFAULT_BASE_BACKOFF_MS,
      10,
      MAX_BACKOFF_MS,
    );
    this.#maxTrackedCursors = clampInt(
      safeOpts.maxTrackedCursors,
      DEFAULT_MAX_TRACKED_CURSORS,
      4,
      512,
    );
    this.#eagerHandoffSync = safeOpts.eagerHandoffSync !== false;
    this.#fetchFn =
      typeof safeOpts.fetchFn === 'function'
        ? safeOpts.fetchFn
        : typeof globalThis.fetch === 'function'
          ? globalThis.fetch.bind(globalThis)
          : null;
    this.#now = typeof safeOpts.now === 'function' ? safeOpts.now : () => Date.now();
    this.#doc = safeOpts.doc !== undefined ? safeOpts.doc : (globalThis.document ?? null);
    this.#win = safeOpts.win !== undefined ? safeOpts.win : (globalThis.window ?? null);
    this.#nav = safeOpts.nav !== undefined ? safeOpts.nav : (globalThis.navigator ?? null);
    if (typeof safeOpts.readPos === 'function') this.#readPos = safeOpts.readPos;
    if (typeof safeOpts.onOpRejected === 'function') this.#onOpRejected = safeOpts.onOpRejected;
    if (typeof safeOpts.onOpAck === 'function') this.#onOpAck = safeOpts.onOpAck;
    if (typeof safeOpts.onRegionHandoff === 'function') {
      this.#onRegionHandoff = safeOpts.onRegionHandoff;
    }
    if (typeof safeOpts.onStatusChange === 'function')
      this.#onStatusChange = safeOpts.onStatusChange;
    this.#allowWorker =
      safeOpts.useWorker !== false &&
      typeof safeOpts.fetchFn !== 'function' &&
      typeof safeOpts.now !== 'function';
    this.#injectedNetHost = safeOpts.netHost ?? null;
  }

  #ensureWorker(): NetWorkerHost | null {
    if (this.#netHost) return this.#netHost;
    if (this.#stopped || !this.#allowWorker || !this.isNetworkEnabled()) return null;
    let host: NetWorkerHost | null = null;
    if (this.#injectedNetHost) {
      this.#injectedNetHost.retain();
      host = this.#injectedNetHost;
    } else {
      host = acquireSharedNetWorkerHost();
    }
    if (!host) return null;

    this.#netHost = host;
    this.#netClientId = host.nextClientId();
    this.#unsubNetHost = host.subscribe((msg: NetWorkerOutMessage) => {
      if (this.#stopped) return;
      if (msg.type === 'sw:status' && msg.id === this.#netClientId) {
        this.#appliedCount = msg.status.appliedCount;
        this.#lastError = msg.status.lastError;
        this.#cursors.clear();
        for (const [k, v] of msg.cursors) this.#cursors.set(k, v);
        this.#emitStatus();
        return;
      }
      if (msg.type === 'sw:op' && msg.id === this.#netClientId) {
        addBounded(this.#seenSeqs, msg.op.seq);
        addBounded(this.#seenClientOpIds, msg.op.clientOpId);
        this.#appliedCount += 1;
        for (const listener of [...this.#listeners]) {
          try {
            listener(msg.op);
          } catch {
            // Isolate individual subscriber throws.
          }
        }
        return;
      }
      if (msg.type === 'sw:ack' && msg.id === this.#netClientId) {
        const idx = this.#pending.findIndex(
          (p) => p.ringKey === msg.ringKey && p.op.clientOpId === msg.op.clientOpId,
        );
        if (idx >= 0) this.#pending.splice(idx, 1);
        addBounded(this.#seenClientOpIds, msg.op.clientOpId);
        this.#sentCount += 1;
        this.#notifyAck({ ringKey: msg.ringKey, op: msg.op, duplicate: msg.duplicate });
        return;
      }
      if (msg.type === 'sw:rejected' && msg.id === this.#netClientId) {
        const idx = this.#pending.findIndex((p) => p.op.clientOpId === msg.op.clientOpId);
        if (idx >= 0) this.#pending.splice(idx, 1);
        this.#rejectedCount += 1;
        this.#notifyRejected({
          op: msg.op,
          status: msg.status,
          reason: msg.reason,
          kind: msg.kind,
        });
        return;
      }
      if (msg.type === 'sw:handoff' && msg.id === this.#netClientId) {
        this.#handoffCount = Math.max(this.#handoffCount, msg.event.handoffCount);
        this.#notifyHandoff(msg.event);
        return;
      }
      if (msg.type === 'sw:reply' && msg.id === this.#netClientId) {
        const resolve = this.#pendingReplies.get(msg.reqId);
        if (resolve) {
          this.#pendingReplies.delete(msg.reqId);
          resolve(msg.result);
        }
      }
    });

    host.post({
      type: 'sw:init',
      id: this.#netClientId,
      config: {
        origin: this.#origin,
        ringKey: this.#ringKey,
        circumferenceM: this.#circumferenceM,
        generator: this.#generator,
        ends: this.#ends,
        bands: this.#bands,
        sharedMode: this.#sharedMode,
        allowOnUntouched: this.#allowOnUntouched,
        hideAgents: this.#hideAgents,
        pollIntervalMs: 0, // page schedules targeted reads through sw:pullRegion
        pageLimit: this.#pageLimit,
        maxPagesPerPull: this.#maxPagesPerPull,
        maxPendingOps: this.#maxPendingOps,
        maxAttempts: this.#maxAttempts,
        baseBackoffMs: this.#baseBackoffMs,
        maxTrackedCursors: this.#maxTrackedCursors,
        eagerHandoffSync: this.#eagerHandoffSync,
        online: this.isOnline(),
      },
    });
    if (this.#activePos) {
      host.post({ type: 'sw:setPosition', id: this.#netClientId, pos: this.#activePos });
    }
    for (const item of this.#pending) {
      host.post({ type: 'sw:enqueueOp', id: this.#netClientId, op: item.op });
    }
    return host;
  }

  #requestWorker<T>(send: (reqId: number) => void, fallback: T): Promise<T> {
    if (!this.#netHost || this.#stopped) return Promise.resolve(fallback);
    const reqId = this.#nextReqId++;
    return new Promise<T>((resolve) => {
      this.#pendingReplies.set(reqId, (res) => resolve((res ?? fallback) as T));
      send(reqId);
    });
  }

  /** True when network sync is permitted for the current session mode and ring key. */
  isNetworkEnabled(): boolean {
    if (this.#stopped) return false;
    if (!this.#ringKey) return false;
    if (!this.#sharedMode && !this.#allowOnUntouched) return false;
    return this.#fetchFn !== null;
  }

  isOnline(): boolean {
    if (!this.#nav || typeof this.#nav.onLine !== 'boolean') return true;
    return this.#nav.onLine;
  }

  /** Configured maximum number of queued outgoing ops retained in memory (`1..1024`). */
  maxPendingOps(): number {
    return this.#maxPendingOps;
  }

  habitat(): SharedWorldHabitatMetadata {
    return {
      generator: this.#generator,
      ends: this.#ends,
      optionBPairCount: resolveSharedWorldOptionBPairCount({
        ends: this.#ends,
        bands: this.#bands,
        generator: this.#generator,
      }),
    };
  }

  stripAt(
    pos: Readonly<RingPos> | null | undefined = this.#activePos,
  ): SharedWorldStripClassification {
    return classifySharedWorldStrip(pos, {
      generator: this.#generator,
      ends: this.#ends,
      bands: this.#bands,
      circumferenceM: this.#circumferenceM,
    });
  }

  status(): SharedWorldSyncStatus {
    const hab = this.habitat();
    const strip = this.stripAt(this.#activePos);
    return {
      active: this.#started && !this.#stopped && this.isNetworkEnabled(),
      sharedMode: this.#sharedMode,
      ringKey: this.#ringKey,
      generator: hab.generator,
      habitatEnds: hab.ends,
      optionBPairCount: hab.optionBPairCount,
      stripSurface: strip.surface,
      region: this.#activeRegions[0] ?? null,
      activeRegions: this.#activeRegions.map((r) => ({ rs: r.rs, ru: r.ru })),
      hideAgents: this.#hideAgents,
      pendingCount: this.#pending.length,
      appliedCount: this.#appliedCount,
      handoffCount: this.#handoffCount,
      retryCount: this.#retryCount,
      rejectedCount: this.#rejectedCount,
      evictedCount: this.#evictedCount,
      online: this.isOnline(),
      lastError: this.#lastError,
    };
  }

  telemetry(): SharedWorldSyncTelemetry {
    return {
      handoffCount: this.#handoffCount,
      sentCount: this.#sentCount,
      retryCount: this.#retryCount,
      rejectedCount: this.#rejectedCount,
      exhaustedCount: this.#exhaustedCount,
      evictedCount: this.#evictedCount,
      lastRetryDelayMs: this.#lastRetryDelayMs,
      pullRetryCount: this.#pullRetryCount,
      lastPullBackoffMs: this.#lastPullBackoffMs,
      nextPullAllowedMs: this.#nextPullAllowedMs,
      trackedCursors: this.#cursors.size,
    };
  }

  onRemoteOp(listener: RemoteOpListener): () => void {
    if (typeof listener !== 'function') return () => {};
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  onOpAck(listener: OpAckListener): () => void {
    if (typeof listener !== 'function') return () => {};
    this.#ackListeners.add(listener);
    return () => {
      this.#ackListeners.delete(listener);
    };
  }

  onOpRejected(listener: OpRejectedListener): () => void {
    if (typeof listener !== 'function') return () => {};
    this.#rejectedListeners.add(listener);
    return () => {
      this.#rejectedListeners.delete(listener);
    };
  }

  onRegionHandoff(listener: RegionHandoffListener): () => void {
    if (typeof listener !== 'function') return () => {};
    this.#handoffListeners.add(listener);
    return () => {
      this.#handoffListeners.delete(listener);
    };
  }

  /** Switches active ring metadata, resetting region cursors, pull backoff, and ring-local dedupe sets. */
  setRing(
    ringKey: string,
    circumferenceM: number,
    sharedMode?: boolean,
    habitat?: {
      readonly generator?: string;
      readonly ends?: 'rim' | 'caps';
      readonly bands?: number;
    },
  ): void {
    if (this.#stopped) return;
    const nextKey = typeof ringKey === 'string' ? ringKey.trim().toLowerCase() : '';
    const nextCirc =
      typeof circumferenceM === 'number' && Number.isFinite(circumferenceM) && circumferenceM > 0
        ? circumferenceM
        : 0;
    const nextShared = sharedMode !== undefined ? Boolean(sharedMode) : this.#sharedMode;
    const nextGenerator = habitat
      ? normalizeSharedWorldGenerator(habitat.generator)
      : this.#generator;
    const nextEnds = habitat ? (habitat.ends === 'caps' ? 'caps' : 'rim') : this.#ends;
    const nextBands = habitat
      ? typeof habitat.bands === 'number' && Number.isFinite(habitat.bands) && habitat.bands >= 1
        ? Math.floor(habitat.bands)
        : undefined
      : this.#bands;
    const ringChanged = nextKey !== this.#ringKey || nextShared !== this.#sharedMode;
    const habitatChanged =
      nextGenerator !== this.#generator || nextEnds !== this.#ends || nextBands !== this.#bands;
    this.#ringKey = nextKey;
    this.#circumferenceM = nextCirc;
    this.#sharedMode = nextShared;
    this.#generator = nextGenerator;
    this.#ends = nextEnds;
    this.#bands = nextBands;
    if (ringChanged) {
      this.#cursors.clear();
      this.#seenClientOpIds.clear();
      this.#seenSeqs.clear();
      this.#pendingHandoffResync = false;
      this.#pullConsecutiveFailures = 0;
      this.#lastPullBackoffMs = 0;
      this.#nextPullAllowedMs = 0;
      this.#activeRegions =
        this.#activePos && this.#circumferenceM > 0
          ? neighborRegionCoords(this.#activePos, this.#circumferenceM)
          : [];
      this.#lastError = null;
      this.#netHost?.post({
        type: 'sw:setRing',
        id: this.#netClientId,
        ringKey: this.#ringKey,
        circumferenceM: this.#circumferenceM,
        sharedMode: this.#sharedMode,
        meta: { generator: this.#generator, ends: this.#ends, bands: this.#bands },
      });
      this.#emitStatus();
    } else if (habitatChanged) {
      this.#netHost?.post({
        type: 'sw:setRing',
        id: this.#netClientId,
        ringKey: this.#ringKey,
        circumferenceM: this.#circumferenceM,
        sharedMode: this.#sharedMode,
        meta: { generator: this.#generator, ends: this.#ends, bands: this.#bands },
      });
      this.#emitStatus();
    }
  }

  /** Updates the player's world position to track active `(rs, ru)` and border neighbors. */
  setPosition(pos: Readonly<RingPos> | null | undefined): SharedWorldRegionCoord | null {
    return this.#applyPosition(pos, true);
  }

  #applyPosition(
    pos: Readonly<RingPos> | null | undefined,
    allowEagerSync: boolean,
  ): SharedWorldRegionCoord | null {
    if (this.#stopped || !pos || this.#circumferenceM <= 0) return null;
    this.#activePos = { ts0: pos.ts0, s: pos.s, u: pos.u, h: pos.h };
    const prevRegions = this.#activeRegions;
    const prevPrimary = prevRegions[0] ?? null;
    const prevKeys = new Set(prevRegions.map((r) => regionKey(r)));

    const next = neighborRegionCoords(this.#activePos, this.#circumferenceM);
    const nextPrimary = next[0] ?? null;
    this.#activeRegions = next;
    this.#netHost?.post({ type: 'sw:setPosition', id: this.#netClientId, pos: this.#activePos });

    const primaryChanged =
      prevPrimary !== null &&
      nextPrimary !== null &&
      (prevPrimary.rs !== nextPrimary.rs || prevPrimary.ru !== nextPrimary.ru);
    const enteredRegions =
      prevRegions.length > 0 ? next.filter((r) => !prevKeys.has(regionKey(r))) : [];

    if (primaryChanged || enteredRegions.length > 0) {
      this.#handoffCount += 1;
      safeObsCount('shared_world.region_handoff', 1);
      if (nextPrimary) {
        const hab = this.habitat();
        const strip = this.stripAt(this.#activePos);
        this.#notifyHandoff({
          ringKey: this.#ringKey,
          from: prevPrimary,
          to: nextPrimary,
          enteredRegions: enteredRegions.map((r) => ({ rs: r.rs, ru: r.ru })),
          activeRegions: next.map((r) => ({ rs: r.rs, ru: r.ru })),
          handoffCount: this.#handoffCount,
          generator: hab.generator,
          optionBPairCount: hab.optionBPairCount,
          stripSurface: strip.surface,
        });
      }
      this.#emitStatus();
      if (
        allowEagerSync &&
        this.#started &&
        this.#eagerHandoffSync &&
        this.isNetworkEnabled() &&
        this.isOnline() &&
        this.#doc?.visibilityState !== 'hidden' &&
        this.#now() >= this.#nextPullAllowedMs
      ) {
        if (this.#pulling) {
          this.#pendingHandoffResync = true;
        } else {
          void this.syncNow();
        }
      }
    } else if (prevPrimary === null && nextPrimary !== null) {
      this.#emitStatus();
    }
    return nextPrimary;
  }

  /** Toggles the human-sovereignty AI explorer filter (`hideAgents=1`). */
  setHideAgents(hide: boolean): void {
    if (this.#stopped) return;
    const next = Boolean(hide);
    if (next === this.#hideAgents) return;
    const reShowingAgents = this.#hideAgents && !next;
    this.#hideAgents = next;
    if (reShowingAgents) {
      // Rewind cursors so previously filtered agent ops can be pulled without duplicating seen seqs.
      this.#cursors.clear();
    }
    this.#netHost?.post({
      type: 'sw:setHideAgents',
      id: this.#netClientId,
      hide: this.#hideAgents,
    });
    this.#emitStatus();
  }

  /**
   * Queues an idempotent outgoing op for `POST /_/w/:ringKey/ops`.
   * Returns `false` without network I/O when dormant (e.g. untouched `/r/` ring) or duplicate.
   */
  enqueueOp(op: SharedWorldOpSubmission): boolean {
    if (!this.isNetworkEnabled()) return false;
    if (
      !op ||
      typeof op !== 'object' ||
      Array.isArray(op) ||
      !Object.hasOwn(op, 'clientOpId') ||
      typeof op.clientOpId !== 'string' ||
      !op.clientOpId ||
      !isBoundedRegionCoord(op.rs) ||
      !isBoundedRegionCoord(op.ru)
    ) {
      return false;
    }
    if (this.#seenClientOpIds.has(op.clientOpId)) return false;
    if (
      this.#pending.some((p) => p.ringKey === this.#ringKey && p.op.clientOpId === op.clientOpId)
    ) {
      return false;
    }
    if (this.#pending.length >= this.#maxPendingOps) {
      // A worker owns its POST lifecycle: any mirrored entry may already be accepted.
      // Reject the newcomer if we cannot identify a safe waiting entry to evict.
      const index = this.#netHost ? -1 : this.#pending.findIndex((p) => p !== this.#inFlight);
      const evicted = index < 0 ? undefined : this.#pending.splice(index, 1)[0];
      this.#evictedCount += 1;
      this.#rejectedCount += 1;
      safeObsCount('shared_world.op_evicted', 1);
      this.#notifyRejected({
        op: evicted?.op ?? op,
        status: 0,
        reason: 'queue-overflow',
        kind: 'evicted',
      });
      if (!evicted) {
        this.#emitStatus();
        return false;
      }
    }
    this.#pending.push({
      ringKey: this.#ringKey,
      op,
      attempts: 0,
      nextAttemptMs: this.#now(),
    });
    this.#netHost?.post({ type: 'sw:enqueueOp', id: this.#netClientId, op });
    if (this.#offRefresh) queueMicrotask(() => void this.flushQueue());
    this.#emitStatus();
    return true;
  }

  /** Flushes due outgoing ops to `POST /_/w/:ringKey/ops`, preserving retry backoff on transient errors. */
  async flushQueue(): Promise<{ sent: number; failed: number; remaining: number }> {
    if (!this.isNetworkEnabled() || !this.isOnline() || this.#flushing) {
      return { sent: 0, failed: 0, remaining: this.#pending.length };
    }
    const host = this.#ensureWorker();
    if (host) {
      return this.#requestWorker(
        (reqId) => host.post({ type: 'sw:flushQueue', id: this.#netClientId, reqId }),
        { sent: 0, failed: 0, remaining: this.#pending.length },
      );
    }
    const fetchFn = this.#fetchFn;
    if (!fetchFn) return { sent: 0, failed: 0, remaining: this.#pending.length };

    this.#flushing = true;
    let sent = 0;
    let failed = 0;
    try {
      const nowMs = this.#now();
      let i = 0;
      while (i < this.#pending.length && !this.#stopped) {
        const entry = this.#pending[i];
        if (!entry) break;
        if (entry.nextAttemptMs > nowMs) {
          i++;
          continue;
        }
        const url = `${this.#origin}${SHARED_WORLD_ENDPOINT_PREFIX}${encodeURIComponent(entry.ringKey)}/ops`;
        this.#inFlight = entry;
        try {
          const res = await fetchFn(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(entry.op),
          });
          if (this.#stopped) break;
          if (res.ok) {
            let duplicate = false;
            try {
              const ackJson: unknown = await res.json();
              if (
                ackJson &&
                typeof ackJson === 'object' &&
                !Array.isArray(ackJson) &&
                own(ackJson as Record<string, unknown>, 'duplicate') === true
              ) {
                duplicate = true;
              }
            } catch {
              // Empty or non-JSON 2xx response still counts as acknowledged.
            }
            if (this.#stopped) break;
            const liveIdx = this.#pending.indexOf(entry);
            if (liveIdx === -1) continue;
            this.#pending.splice(liveIdx, 1);
            if (this.#ringKey === entry.ringKey) {
              addBounded(this.#seenClientOpIds, entry.op.clientOpId);
            }
            this.#lastError = null;
            this.#sentCount += 1;
            sent++;
            safeObsCount('shared_world.op_sent', 1);
            this.#notifyAck({ ringKey: entry.ringKey, op: entry.op, duplicate });
            i = liveIdx;
            continue;
          }
          let reason = `HTTP ${res.status}`;
          try {
            const errJson: unknown = await res.json();
            if (errJson && typeof errJson === 'object' && !Array.isArray(errJson)) {
              const rawErr = own(errJson as Record<string, unknown>, 'error');
              if (typeof rawErr === 'string') reason = rawErr;
            }
          } catch {
            // Keep HTTP status fallback.
          }
          if (this.#stopped) break;
          const liveIdx = this.#pending.indexOf(entry);
          if (liveIdx === -1) continue;
          if (isPermanentRejection(res.status)) {
            this.#pending.splice(liveIdx, 1);
            failed++;
            this.#rejectedCount += 1;
            this.#lastError = reason;
            safeObsCount('shared_world.op_rejected', 1);
            this.#notifyRejected({
              op: entry.op,
              status: res.status,
              reason,
              kind: 'permanent',
            });
            i = liveIdx;
            continue;
          }
          // Transient 429 / 5xx -> retry with Retry-After or capped exponential backoff.
          entry.attempts += 1;
          failed++;
          this.#lastError = reason;
          if (entry.attempts >= this.#maxAttempts) {
            this.#pending.splice(liveIdx, 1);
            this.#rejectedCount += 1;
            this.#exhaustedCount += 1;
            safeObsCount('shared_world.op_exhausted', 1);
            this.#notifyRejected({
              op: entry.op,
              status: res.status,
              reason,
              kind: 'exhausted',
            });
            i = liveIdx;
          } else {
            const nowAfterMs = this.#now();
            const retryAfterMs = parseRetryAfterMs(
              res.headers?.get?.('retry-after') ?? null,
              nowAfterMs,
            );
            const expDelay = Math.min(
              MAX_BACKOFF_MS,
              this.#baseBackoffMs * 2 ** (entry.attempts - 1),
            );
            const delay = retryAfterMs !== null ? Math.max(expDelay, retryAfterMs) : expDelay;
            entry.nextAttemptMs = nowAfterMs + delay;
            this.#retryCount += 1;
            this.#lastRetryDelayMs = delay;
            safeObsCount('shared_world.op_retry', 1);
            i = liveIdx + 1;
          }
        } catch (err) {
          if (this.#stopped) break;
          const catchIdx = this.#pending.indexOf(entry);
          if (catchIdx === -1) continue;
          entry.attempts += 1;
          failed++;
          const reason = err instanceof Error ? err.message : 'network error';
          this.#lastError = reason;
          if (entry.attempts >= this.#maxAttempts) {
            this.#pending.splice(catchIdx, 1);
            this.#rejectedCount += 1;
            this.#exhaustedCount += 1;
            safeObsCount('shared_world.op_exhausted', 1);
            this.#notifyRejected({ op: entry.op, status: 0, reason, kind: 'exhausted' });
            i = catchIdx;
          } else {
            const delay = Math.min(MAX_BACKOFF_MS, this.#baseBackoffMs * 2 ** (entry.attempts - 1));
            entry.nextAttemptMs = this.#now() + delay;
            this.#retryCount += 1;
            this.#lastRetryDelayMs = delay;
            safeObsCount('shared_world.op_retry', 1);
            i = catchIdx + 1;
          }
        } finally {
          this.#inFlight = null;
        }
      }
    } finally {
      this.#flushing = false;
      this.#emitStatus();
    }
    return { sent, failed, remaining: this.#pending.length };
  }

  /** Pulls new ops for one `(rs, ru)` region from `since` cursor and dispatches them to listeners. */
  async pullRegion(
    rs: number,
    ru: number,
    kindFilter?: SharedWorldOpKind,
  ): Promise<{ applied: number; nextSeq: number }> {
    if (!isBoundedRegionCoord(rs) || !isBoundedRegionCoord(ru)) {
      return { applied: 0, nextSeq: 0 };
    }
    const coordKey = regionKey({ rs, ru });
    const startCursor = this.#cursors.since(coordKey);
    if (!this.isNetworkEnabled() || !this.isOnline() || this.#now() < this.#nextPullAllowedMs) {
      return { applied: 0, nextSeq: startCursor };
    }
    const fetchFn = this.#fetchFn;
    if (!fetchFn) return { applied: 0, nextSeq: startCursor };

    const host = this.#ensureWorker();
    if (host) {
      return this.#requestWorker(
        (reqId) =>
          host.post({
            type: 'sw:pullRegion',
            id: this.#netClientId,
            reqId,
            rs,
            ru,
            kindFilter,
          }),
        { applied: 0, nextSeq: startCursor },
      );
    }

    let cursor = startCursor;
    let applied = 0;
    const pullRingKey = this.#ringKey;

    for (let page = 0; page < this.#maxPagesPerPull && !this.#stopped; page++) {
      // Abort cleanly if the user switched rings mid-pull.
      if (this.#ringKey !== pullRingKey) break;
      const qs = new URLSearchParams({
        since: String(cursor),
        limit: String(this.#pageLimit),
      });
      if (kindFilter) qs.set('kind', kindFilter);
      if (this.#hideAgents) qs.set('hideAgents', '1');
      const url =
        `${this.#origin}${SHARED_WORLD_ENDPOINT_PREFIX}${encodeURIComponent(pullRingKey)}` +
        `/region/${rs}/${ru}?${qs.toString()}`;

      let res: Response;
      try {
        res = await fetchFn(url, { method: 'GET' });
      } catch (err) {
        this.#lastError = err instanceof Error ? err.message : 'network error';
        this.#recordPullBackoff(null);
        this.#emitStatus();
        break;
      }
      if (!res.ok) {
        this.#lastError = `HTTP ${res.status}`;
        if (res.status === 429 || res.status >= 500) {
          this.#recordPullBackoff(res.headers?.get?.('retry-after') ?? null);
        }
        this.#emitStatus();
        break;
      }
      let rawData: unknown;
      try {
        rawData = await res.json();
      } catch {
        this.#lastError = 'invalid region JSON';
        this.#emitStatus();
        break;
      }
      if (this.#ringKey !== pullRingKey || this.#stopped) break;
      const dataObj =
        rawData && typeof rawData === 'object' && !Array.isArray(rawData)
          ? (rawData as Record<string, unknown>)
          : null;
      if (!dataObj) {
        this.#lastError = 'invalid region JSON';
        this.#emitStatus();
        break;
      }
      this.#pullConsecutiveFailures = 0;
      this.#lastPullBackoffMs = 0;
      this.#nextPullAllowedMs = 0;

      const rawOps = own(dataObj, 'ops');
      const ops = Array.isArray(rawOps) ? rawOps : [];
      let pageMaxSeq = cursor;
      for (const candidate of ops) {
        if (!isValidRemoteOp(candidate)) continue;
        if (candidate.seq > pageMaxSeq) pageMaxSeq = candidate.seq;
        if (this.#hideAgents && candidate.authorKind === 'agent') continue;
        if (this.#seenSeqs.has(candidate.seq) || this.#seenClientOpIds.has(candidate.clientOpId)) {
          continue;
        }
        addBounded(this.#seenSeqs, candidate.seq);
        addBounded(this.#seenClientOpIds, candidate.clientOpId);
        this.#appliedCount += 1;
        applied += 1;
        for (const listener of [...this.#listeners]) {
          try {
            listener(candidate);
          } catch {
            // Isolate individual subscriber throws.
          }
        }
      }

      const rawNextSeq = own(dataObj, 'nextSeq');
      const nextSeq =
        typeof rawNextSeq === 'number' &&
        Number.isSafeInteger(rawNextSeq) &&
        rawNextSeq > pageMaxSeq
          ? rawNextSeq
          : pageMaxSeq;
      cursor = Math.max(cursor, nextSeq);
      // Touch cursor entry for LRU ordering and prune distant regions cleanly.
      this.#cursors.advance(coordKey, cursor);
      this.#pruneCursors();
      this.#lastError = null;
      if (!own(dataObj, 'hasMore') || ops.length === 0) break;
    }

    if (applied > 0) safeObsCount('shared_world.ops_pulled', applied);
    this.#emitStatus();
    return { applied, nextSeq: cursor };
  }

  /** Flushes pending outgoing ops and pulls the active region plus border neighbors. */
  async syncNow(): Promise<{ sent: number; applied: number }> {
    this.#samplePosition();
    if (!this.isNetworkEnabled() || !this.isOnline()) return { sent: 0, applied: 0 };
    const host = this.#ensureWorker();
    if (host) {
      return this.#requestWorker(
        (reqId) =>
          host.post({
            type: 'sw:syncNow',
            id: this.#netClientId,
            reqId,
            pos: this.#activePos,
          }),
        { sent: 0, applied: 0 },
      );
    }
    const flushed = await this.flushQueue();
    if (this.#pulling || this.#stopped) return { sent: flushed.sent, applied: 0 };

    this.#pulling = true;
    let applied = 0;
    try {
      for (let pass = 0; pass <= MAX_HANDOFF_RESYNC_PASSES && !this.#stopped; pass++) {
        this.#pendingHandoffResync = false;
        const regions =
          this.#activeRegions.length > 0
            ? [...this.#activeRegions]
            : [regionCoordForPos(this.#activePos, this.#circumferenceM)];
        for (const coord of regions) {
          if (this.#stopped) break;
          const res = await this.pullRegion(coord.rs, coord.ru);
          applied += res.applied;
        }
        if (!this.#pendingHandoffResync) break;
      }
    } finally {
      this.#pulling = false;
      this.#pendingHandoffResync = false;
    }
    return { sent: flushed.sent, applied };
  }

  /** Starts periodic polling and passive online/visibility listeners (idempotent). */
  start(): void {
    if (this.#stopped || this.#started) return;
    this.#started = true;
    safeCall(() =>
      this.#doc?.addEventListener('visibilitychange', this.#onVisibilityChange, { passive: true }),
    );
    safeCall(() => this.#win?.addEventListener('online', this.#onOnline, { passive: true }));
    safeCall(() => this.#win?.addEventListener('offline', this.#onOffline, { passive: true }));
    const host = this.#ensureWorker();
    if (this.#pollIntervalMs > 0) {
      this.#offRefresh = regionRefresh.register({
        store: 'ops',
        interval: this.#pollIntervalMs,
        ring: () => this.#ringKey,
        targets: () => (this.#sharedMode && this.isNetworkEnabled() ? this.#activeRegions : []),
        pull: async ({ rs, ru }) => {
          if (this.#doc?.visibilityState !== 'hidden' && this.#now() >= this.#nextPullAllowedMs) {
            await this.pullRegion(rs, ru);
          }
        },
        maintain: () => {
          if (!this.#sharedMode || this.#doc?.visibilityState === 'hidden') return;
          if (this.#pending.length) void this.flushQueue();
          if (this.#readPos) safeCall(() => this.setPosition(this.#readPos?.()));
        },
      });
    }
    if (host) {
      host.post({
        type: 'sw:visibility',
        id: this.#netClientId,
        hidden: this.#doc?.visibilityState === 'hidden',
      });
      host.post({ type: 'sw:start', id: this.#netClientId });
      this.#emitStatus();
      return;
    }
    this.#emitStatus();
    if (this.isNetworkEnabled()) {
      void this.syncNow();
    }
  }

  /** Stops timers, detaches listeners, and prevents further network activity (idempotent). */
  stop(): void {
    if (this.#stopped) return;
    this.#stopped = true;
    this.#started = false;
    this.#offRefresh?.();
    this.#offRefresh = undefined;
    safeCall(() => this.#doc?.removeEventListener('visibilitychange', this.#onVisibilityChange));
    safeCall(() => this.#win?.removeEventListener('online', this.#onOnline));
    safeCall(() => this.#win?.removeEventListener('offline', this.#onOffline));
    if (this.#netHost) {
      safeCall(this.#unsubNetHost);
      this.#unsubNetHost = null;
      this.#netHost.post({ type: 'sw:stop', id: this.#netClientId });
      this.#netHost.release();
      this.#netHost = null;
    }
    for (const resolve of this.#pendingReplies.values()) {
      try {
        resolve(undefined);
      } catch {
        // Ignore teardown resolution errors.
      }
    }
    this.#pendingReplies.clear();
    this.#pendingHandoffResync = false;
    this.#pullConsecutiveFailures = 0;
    this.#lastPullBackoffMs = 0;
    this.#nextPullAllowedMs = 0;
    this.#listeners.clear();
    this.#ackListeners.clear();
    this.#rejectedListeners.clear();
    this.#handoffListeners.clear();
  }

  #dedupeLifecycleEvent(ev: Event | undefined): boolean {
    if (!ev || typeof ev !== 'object') return false;
    if (this.#seenLifecycleEvents.has(ev)) return true;
    this.#seenLifecycleEvents.add(ev);
    return false;
  }

  #recordPullBackoff(retryAfterHeader: string | null): void {
    this.#pullConsecutiveFailures += 1;
    this.#pullRetryCount += 1;
    const nowAfterMs = this.#now();
    const retryAfterMs = parseRetryAfterMs(retryAfterHeader, nowAfterMs);
    const expDelay = Math.min(
      MAX_BACKOFF_MS,
      this.#baseBackoffMs * 2 ** (this.#pullConsecutiveFailures - 1),
    );
    const delay = retryAfterMs !== null ? Math.max(expDelay, retryAfterMs) : expDelay;
    this.#lastPullBackoffMs = delay;
    this.#nextPullAllowedMs = nowAfterMs + delay;
    safeObsCount('shared_world.pull_backoff', 1);
  }

  #pruneCursors(): void {
    if (this.#cursors.size <= this.#maxTrackedCursors) return;
    const pinned = new Set(this.#activeRegions.map((r) => regionKey(r)));
    for (const k of this.#cursors.keys()) {
      if (this.#cursors.size <= this.#maxTrackedCursors) break;
      if (pinned.has(k)) continue;
      this.#cursors.delete(k);
    }
  }

  #samplePosition(): void {
    if (this.#stopped || !this.#readPos) return;
    try {
      const pos = this.#readPos();
      if (pos) this.#applyPosition(pos, false);
    } catch {
      // Isolate position sampler throws.
    }
  }

  #notifyAck(info: SharedWorldAckOp): void {
    if (this.#onOpAck) {
      try {
        this.#onOpAck(info);
      } catch {
        // Isolate ack observer throws.
      }
    }
    for (const listener of [...this.#ackListeners]) {
      try {
        listener(info);
      } catch {
        // Isolate subscriber throws.
      }
    }
  }

  #notifyRejected(info: SharedWorldRejectedOp): void {
    if (this.#onOpRejected) {
      try {
        this.#onOpRejected(info);
      } catch {
        // Isolate rejection observer throws.
      }
    }
    for (const listener of [...this.#rejectedListeners]) {
      try {
        listener(info);
      } catch {
        // Isolate subscriber throws.
      }
    }
  }

  #notifyHandoff(event: SharedWorldRegionHandoffEvent): void {
    if (this.#onRegionHandoff) {
      try {
        this.#onRegionHandoff(event);
      } catch {
        // Isolate handoff observer throws.
      }
    }
    for (const listener of [...this.#handoffListeners]) {
      try {
        listener(event);
      } catch {
        // Isolate subscriber throws.
      }
    }
  }

  #emitStatus(): void {
    if (!this.#onStatusChange) return;
    try {
      this.#onStatusChange(this.status());
    } catch {
      // Isolate status observer throws.
    }
  }
}

export function createSharedWorldSyncClient(
  opts: SharedWorldSyncClientOptions = {},
): SharedWorldSyncClient {
  return new SharedWorldSyncClient(opts);
}

// Phase-3 shared-world digging & building client:
// - Optimistic local delta overlay with instant rollback on 403 (protected 35 m zone / owner)
//   and 409 (clientOpId conflict) rejections
// - Strict `/r/` zero-network silence (only syncs on `/w/<ring>` shared worlds)
// - Idempotent `clientOpId` queue with exponential retry backoff on transient 429/5xx
// - 32 m volume chunk sync with snapshot + incremental delta cursors and `hideAgents` filter
// - Local Undo and 1-action author rollback
import type { RingPos } from '@arcward/core';
import { obs } from '@arcward/obs';
import { onReportsChanged } from '../echo-stones/report-visibility.ts';
import type { NetWorkerOutMessage } from '../live-presence/net-protocol.ts';
import {
  acquireSharedNetWorkerHost,
  type NetWorkerHost,
} from '../live-presence/net-worker-host.ts';
import {
  type EditTarget,
  editReadPath,
  FALLBACK_MS,
  ReadCursors,
  type ReadPage,
  readEditPages,
  readFailure,
  regionRefresh,
} from '../shared-world/region-refresh.ts';
import { jsonHeadersWithRingSpec, RingSpecHeaders } from '../shared-world/ring-spec-header.ts';
import { neighborRegionCoords, type SharedWorldRegionCoord } from '../shared-world/types.ts';
import { keepOp, reportedBuild } from './moderation.ts';
import {
  type AuthorOwnershipState,
  applySyncViewerAuthor,
  applyVerifiedWriteAck,
  DEFAULT_LOCAL_AUTHOR_ID,
  isTrustedSameOrigin,
  normalizeOrigin,
  ownProp,
  type PendingQueueItem,
  syncAuthorOwnershipFromWorker,
  syncOverlayAndQueueFromWorker,
  wireAuthorId,
} from './ownership.ts';
import {
  type CanonicalSharedEditOp,
  chunkAndRegionForPos,
  chunkKey,
  isPosOnOneillWindowStrip,
  SHARED_EDITS_ENDPOINT_PREFIX,
  type SharedEditChunkCoord,
  type SharedEditDeltaEventDetail,
  type SharedEditOpInput,
  type SharedEditOverlayEntry,
  type SharedEditsStatus,
  validateClientSharedEditOp,
} from './types.ts';

const MAX_POLL_MS = 3_600_000;
const DEFAULT_MAX_PENDING = 128;
const DEFAULT_MAX_ATTEMPTS = 6;
const DEFAULT_BASE_BACKOFF_MS = 1_000;
const MAX_BACKOFF_MS = 30_000;
const MAX_SEEN_SEQS = 10_000;

function addBoundedSeq(set: Set<number>, seq: number): void {
  if (set.has(seq)) return;
  if (set.size >= MAX_SEEN_SEQS) {
    const oldest = set.values().next().value;
    if (oldest !== undefined) set.delete(oldest);
  }
  set.add(seq);
}

export interface SharedEditsClientOptions {
  readonly origin?: string;
  readonly ringKey?: string;
  readonly ringSpecHeader?: string; // proves ringKey to the collector (#5901)
  readonly circumferenceM?: number;
  readonly ends?: 'rim' | 'caps';
  readonly bands?: number;
  readonly generator?: string;
  readonly authorId?: string;
  /** True on `/w/<ring>` shared worlds; false enforces strict `/r/` zero-network silence. */
  readonly sharedMode?: boolean;
  /** Explicit test opt-in to enable network sync when `sharedMode === false`. */
  readonly allowOnUntouched?: boolean;
  readonly hideAgents?: boolean;
  readonly pollIntervalMs?: number;
  readonly maxPendingOps?: number;
  readonly maxAttempts?: number;
  readonly baseBackoffMs?: number;
  readonly fetchFn?: typeof fetch;
  readonly now?: () => number;
  readonly readPos?: () => Readonly<RingPos> | null | undefined;
  readonly doc?: Pick<
    Document,
    'visibilityState' | 'addEventListener' | 'removeEventListener'
  > | null;
  readonly win?: Pick<Window, 'addEventListener' | 'removeEventListener'> | null;
  readonly nav?: Pick<Navigator, 'onLine'> | null;
  readonly onStatusChange?: (status: SharedEditsStatus) => void;
  readonly onDelta?: (detail: SharedEditDeltaEventDetail) => void;
  /** Offload HTTP polling, JSON parsing & edit sync to the dedicated `net` Web Worker in browsers (default `true`). */
  readonly useWorker?: boolean;
  /** Optional `NetWorkerHost` injection for deterministic worker tests. */
  readonly netHost?: NetWorkerHost | null;
}

export type SubmitEditClientResult =
  | {
      readonly ok: true;
      readonly entry: SharedEditOverlayEntry;
      readonly queuedForNetwork: boolean;
    }
  | { readonly ok: false; readonly error: string };

function safeCall(fn: (() => void) | null | undefined): void {
  if (typeof fn !== 'function') return;
  try {
    fn();
  } catch {
    // Isolate teardown throws.
  }
}

function safeObsCount(name: string, n: number): void {
  try {
    obs.count(name, n);
  } catch {
    // Isolate telemetry errors.
  }
}

function isPermanentRejectStatus(status: number): boolean {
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

function parseRetryAfterMs(res: Response, baseBackoffMs: number): number | null {
  try {
    const raw = res.headers?.get?.('Retry-After')?.trim();
    if (!raw || !/^\d+$/.test(raw)) return null;
    const secs = Number(raw);
    if (!Number.isFinite(secs) || secs <= 0) return null;
    return Math.min(MAX_BACKOFF_MS, Math.max(baseBackoffMs, secs * 1_000));
  } catch {
    return null;
  }
}

function formatRejectNotice(status: number, code: string, fallback: string): string {
  if (status === 403 && code === 'protected_zone') {
    return 'Rolled back: protected 35 m spawn or landmark zone.';
  }
  if (status === 403 && code === 'forbidden_owner') {
    return 'Rolled back: you can only remove your own structures.';
  }
  if (status === 409) {
    return 'Rolled back: conflicting edit ID on server.';
  }
  return `Rolled back (${status}): ${fallback}`;
}

export class SharedEditsClient {
  readonly #origin: string;
  readonly #allowOnUntouched: boolean;
  readonly #pollIntervalMs: number;
  readonly #maxPendingOps: number;
  readonly #maxAttempts: number;
  readonly #baseBackoffMs: number;
  readonly #fetchFn: typeof fetch | null;
  readonly #hasCustomFetch: boolean;
  readonly #now: () => number;
  readonly #readPos?: () => Readonly<RingPos> | null | undefined;
  readonly #doc: Pick<
    Document,
    'visibilityState' | 'addEventListener' | 'removeEventListener'
  > | null;
  readonly #win: Pick<Window, 'addEventListener' | 'removeEventListener'> | null;
  readonly #nav: Pick<Navigator, 'onLine'> | null;
  readonly #onStatusChange?: (status: SharedEditsStatus) => void;
  readonly #onDelta?: (detail: SharedEditDeltaEventDetail) => void;
  readonly #allowWorker: boolean;
  readonly #injectedNetHost: NetWorkerHost | null;
  #netHost: NetWorkerHost | null = null;
  #netClientId = 0;
  #unsubNetHost: (() => void) | null = null;
  #nextReqId = 1;
  readonly #pendingReplies = new Map<number, (result: unknown) => void>();

  #ringKey: string;
  readonly #specHeaders = new RingSpecHeaders();
  #circumferenceM: number;
  #ends: 'rim' | 'caps';
  #bands: number | undefined;
  #generator: string | undefined;
  readonly #ownership: AuthorOwnershipState;
  #sharedMode: boolean;
  #hideAgents: boolean;
  #activeChunk: SharedEditChunkCoord | null = null;
  #regions: SharedWorldRegionCoord[] = [];
  #offReports?: () => void;
  #started = false;
  #stopped = false;
  #flushing = false;
  #pulling = false;
  #offRefresh?: () => void;
  #opCounter = 1;
  #rolledBackCount = 0;
  #lastNotice: string | null = null;

  readonly #optimistic = new Map<string, SharedEditOverlayEntry>();
  readonly #seenByWorker = new Set<string>();
  readonly #confirmed = new Map<string, SharedEditOverlayEntry>();
  readonly #pendingQueue: PendingQueueItem[] = [];
  readonly #chunkCursors = new ReadCursors();
  readonly #seenSeqs = new Set<number>();

  readonly #onVisibilityChange = (): void => {
    if (this.#stopped) return;
    if (this.#netHost) {
      this.#netHost.post({
        type: 'se:visibility',
        id: this.#netClientId,
        hidden: this.#doc?.visibilityState === 'hidden',
      });
      return;
    }
    if (this.#doc?.visibilityState === 'visible') {
      void this.syncNow();
    }
  };

  readonly #onOnline = (): void => {
    if (this.#stopped) return;
    if (this.#netHost) {
      this.#netHost.post({ type: 'se:online', id: this.#netClientId, online: true });
      return;
    }
    const t = this.#now();
    for (const item of this.#pendingQueue) item.nextAttemptMs = t;
    this.#emitStatus();
    void this.syncNow();
  };

  readonly #onOffline = (): void => {
    if (this.#stopped) return;
    if (this.#netHost) {
      this.#netHost.post({ type: 'se:online', id: this.#netClientId, online: false });
      return;
    }
    this.#emitStatus();
  };

  constructor(opts: SharedEditsClientOptions = {}) {
    const safeOpts: SharedEditsClientOptions =
      opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
    this.#origin = normalizeOrigin(safeOpts.origin);
    this.#ringKey =
      typeof safeOpts.ringKey === 'string' ? safeOpts.ringKey.trim().toLowerCase() : '';
    this.#specHeaders.remember(this.#ringKey, safeOpts.ringSpecHeader);
    this.#circumferenceM =
      typeof safeOpts.circumferenceM === 'number' &&
      Number.isFinite(safeOpts.circumferenceM) &&
      safeOpts.circumferenceM > 0
        ? safeOpts.circumferenceM
        : 262_144;
    this.#ends = safeOpts.ends === 'caps' ? 'caps' : 'rim';
    this.#bands =
      typeof safeOpts.bands === 'number' && Number.isFinite(safeOpts.bands) && safeOpts.bands >= 1
        ? Math.floor(safeOpts.bands)
        : undefined;
    this.#generator =
      typeof safeOpts.generator === 'string' && safeOpts.generator.trim().length > 0
        ? safeOpts.generator.trim()
        : undefined;
    const initialAuthorId =
      typeof safeOpts.authorId === 'string' && safeOpts.authorId.trim().length > 0
        ? safeOpts.authorId.trim()
        : DEFAULT_LOCAL_AUTHOR_ID;
    this.#ownership = {
      initialAuthorId,
      authorId: initialAuthorId,
      serverAuthorReconciled: false,
    };
    this.#sharedMode = Boolean(safeOpts.sharedMode);
    this.#allowOnUntouched = Boolean(safeOpts.allowOnUntouched);
    this.#hideAgents = Boolean(safeOpts.hideAgents);
    this.#pollIntervalMs =
      typeof safeOpts.pollIntervalMs === 'number' && Number.isFinite(safeOpts.pollIntervalMs)
        ? Math.min(MAX_POLL_MS, Math.max(0, Math.floor(safeOpts.pollIntervalMs)))
        : FALLBACK_MS;
    this.#maxPendingOps =
      typeof safeOpts.maxPendingOps === 'number' &&
      Number.isFinite(safeOpts.maxPendingOps) &&
      safeOpts.maxPendingOps > 0
        ? Math.min(512, Math.floor(safeOpts.maxPendingOps))
        : DEFAULT_MAX_PENDING;
    this.#maxAttempts =
      typeof safeOpts.maxAttempts === 'number' &&
      Number.isFinite(safeOpts.maxAttempts) &&
      safeOpts.maxAttempts > 0
        ? Math.min(20, Math.floor(safeOpts.maxAttempts))
        : DEFAULT_MAX_ATTEMPTS;
    this.#baseBackoffMs =
      typeof safeOpts.baseBackoffMs === 'number' &&
      Number.isFinite(safeOpts.baseBackoffMs) &&
      safeOpts.baseBackoffMs >= 10
        ? Math.min(MAX_BACKOFF_MS, Math.floor(safeOpts.baseBackoffMs))
        : DEFAULT_BASE_BACKOFF_MS;
    this.#hasCustomFetch = typeof safeOpts.fetchFn === 'function';
    this.#fetchFn = this.#hasCustomFetch
      ? (safeOpts.fetchFn as typeof fetch)
      : typeof globalThis.fetch === 'function'
        ? globalThis.fetch.bind(globalThis)
        : null;
    this.#now = typeof safeOpts.now === 'function' ? safeOpts.now : () => Date.now();
    this.#readPos = typeof safeOpts.readPos === 'function' ? safeOpts.readPos : undefined;
    this.#doc = safeOpts.doc !== undefined ? safeOpts.doc : (globalThis.document ?? null);
    this.#win = safeOpts.win !== undefined ? safeOpts.win : (globalThis.window ?? null);
    this.#nav = safeOpts.nav !== undefined ? safeOpts.nav : (globalThis.navigator ?? null);
    this.#onStatusChange =
      typeof safeOpts.onStatusChange === 'function' ? safeOpts.onStatusChange : undefined;
    this.#onDelta = typeof safeOpts.onDelta === 'function' ? safeOpts.onDelta : undefined;
    this.#allowWorker =
      safeOpts.useWorker !== false &&
      typeof safeOpts.fetchFn !== 'function' &&
      typeof safeOpts.now !== 'function';
    this.#injectedNetHost = safeOpts.netHost ?? null;
  }

  #syncOverlayFromWorker(ops: readonly SharedEditOverlayEntry[]): void {
    // Worker snapshots are FIFO but may predate the latest key press. An
    // absent pending command is only a rollback once the worker has seen it.
    const unseen = new Map(this.#optimistic);
    for (const id of this.#seenByWorker) unseen.delete(id);
    this.#seenByWorker.clear();
    for (const op of ops) {
      unseen.delete(op.clientOpId);
      if (op.state === 'pending') this.#seenByWorker.add(op.clientOpId);
    }
    syncOverlayAndQueueFromWorker(
      unseen.size ? [...ops, ...unseen.values()] : ops,
      this.#optimistic,
      this.#confirmed,
      this.#pendingQueue,
      this.#ringKey,
      this.#now(),
    );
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
      if (msg.type === 'se:status' && msg.id === this.#netClientId) {
        if (msg.status.ringKey !== this.#ringKey) return;
        this.#syncOverlayFromWorker(msg.activeOps);
        syncAuthorOwnershipFromWorker(this.#ownership, msg.status.authorId);
        this.#rolledBackCount = msg.status.rolledBackCount;
        this.#lastNotice = msg.status.lastNotice;
        this.#emitStatus();
        return;
      }
      if (msg.type === 'se:delta' && msg.id === this.#netClientId) {
        if (msg.detail.ringKey !== this.#ringKey) return;
        this.#syncOverlayFromWorker(msg.activeOps);
        if (msg.detail.reason === 'confirmed' && msg.detail.op) {
          syncAuthorOwnershipFromWorker(this.#ownership, msg.detail.op.authorId);
        }
        if (msg.detail.message !== undefined) this.#lastNotice = msg.detail.message;
        this.#emitDelta(msg.detail);
        return;
      }
      if (msg.type === 'se:reply' && msg.id === this.#netClientId) {
        const resolve = this.#pendingReplies.get(msg.reqId);
        if (resolve) {
          this.#pendingReplies.delete(msg.reqId);
          resolve(msg.result);
        }
      }
    });

    const initialPending = [...this.#pendingQueue];
    host.post({
      type: 'se:init',
      id: this.#netClientId,
      config: {
        origin: this.#origin,
        ringKey: this.#ringKey,
        ringSpecHeader: this.#specHeaders.get(this.#ringKey),
        circumferenceM: this.#circumferenceM,
        ends: this.#ends,
        bands: this.#bands,
        generator: this.#generator,
        authorId: this.#ownership.authorId,
        sharedMode: this.#sharedMode,
        allowOnUntouched: this.#allowOnUntouched,
        hideAgents: this.#hideAgents,
        pollIntervalMs: 0, // page schedules targeted reads through se:pullChunk
        maxPendingOps: this.#maxPendingOps,
        maxAttempts: this.#maxAttempts,
        baseBackoffMs: this.#baseBackoffMs,
        online: this.isOnline(),
      },
    });
    if (this.#activeChunk) {
      host.post({
        type: 'se:setPosition',
        id: this.#netClientId,
        pos: {
          ts0: 0,
          s: this.#activeChunk.chunkX * 32,
          u: this.#activeChunk.chunkZ * 32,
          h: this.#activeChunk.chunkY * 32,
        },
      });
    }
    for (const item of initialPending) {
      host.post({
        type: 'se:submitOp',
        id: this.#netClientId,
        input: {
          kind: item.entry.kind,
          action: item.entry.action,
          entityId: item.entry.entityId,
          clientOpId: item.entry.clientOpId,
          authorId: item.entry.authorId,
          authorKind: item.entry.authorKind,
          simTimeS: item.entry.simTimeS,
          payload: item.entry.payload as unknown as Readonly<Record<string, unknown>>,
        },
        clientOpId: item.entry.clientOpId,
        createdAt: item.entry.createdAt,
      });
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

  /** True iff network sync is allowed (strictly false on `/r/` untouched rings). */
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

  /** Returns all currently visible active ops (confirmed + pending optimistic, honoring `hideAgents`). */
  activeOps(): SharedEditOverlayEntry[] {
    const out: SharedEditOverlayEntry[] = [];
    for (const entries of [this.#confirmed, this.#optimistic]) {
      for (const op of entries.values()) {
        if (this.#hideAgents && op.authorKind === 'agent') continue;
        if (!this.#reported(op)) out.push(op);
      }
    }
    return out;
  }

  #reported(op: SharedEditOverlayEntry): boolean {
    return this.#sharedMode && reportedBuild(this.#ringKey, op);
  }

  status(): SharedEditsStatus {
    return {
      active: !this.#stopped,
      sharedMode: this.#sharedMode,
      ringKey: this.#ringKey,
      authorId: this.#ownership.authorId,
      activeChunk: this.#activeChunk,
      hideAgents: this.#hideAgents,
      pendingCount: this.#optimistic.size,
      syncedCount: this.#confirmed.size,
      rolledBackCount: this.#rolledBackCount,
      online: this.isOnline(),
      lastNotice: this.#lastNotice,
    };
  }

  setRing(
    ringKey: string,
    circumferenceM: number,
    sharedMode?: boolean,
    habitat?: {
      readonly ends?: 'rim' | 'caps';
      readonly bands?: number;
      readonly generator?: string;
    },
    ringSpecHeader?: string,
  ): void {
    if (this.#stopped) return;
    const nextKey = typeof ringKey === 'string' ? ringKey.trim().toLowerCase() : '';
    this.#specHeaders.remember(nextKey, ringSpecHeader);
    const nextCirc =
      typeof circumferenceM === 'number' && Number.isFinite(circumferenceM) && circumferenceM > 0
        ? circumferenceM
        : this.#circumferenceM;
    const nextShared = sharedMode !== undefined ? Boolean(sharedMode) : this.#sharedMode;
    const changed = nextKey !== this.#ringKey || nextShared !== this.#sharedMode;
    this.#ringKey = nextKey;
    this.#circumferenceM = nextCirc;
    this.#sharedMode = nextShared;
    if (habitat) {
      this.#ends = habitat.ends === 'caps' ? 'caps' : 'rim';
      this.#bands =
        typeof habitat.bands === 'number' && Number.isFinite(habitat.bands) && habitat.bands >= 1
          ? Math.floor(habitat.bands)
          : undefined;
      this.#generator =
        typeof habitat.generator === 'string' && habitat.generator.trim().length > 0
          ? habitat.generator.trim()
          : undefined;
    }
    if (changed) {
      this.#optimistic.clear();
      this.#seenByWorker.clear();
      this.#confirmed.clear();
      this.#pendingQueue.length = 0;
      this.#chunkCursors.clear();
      this.#seenSeqs.clear();
      this.#lastNotice = null;
      this.#netHost?.post({
        type: 'se:setRing',
        ringSpecHeader: this.#specHeaders.get(this.#ringKey),
        id: this.#netClientId,
        ringKey: this.#ringKey,
        circumferenceM: this.#circumferenceM,
        sharedMode: this.#sharedMode,
        meta: { ends: this.#ends, bands: this.#bands, generator: this.#generator },
      });
      this.#emitDelta({ reason: 'reset' });
      this.#emitStatus();
    }
  }

  setPosition(pos: Readonly<RingPos> | null | undefined): SharedEditChunkCoord | null {
    if (this.#stopped || !pos || this.#circumferenceM <= 0) return null;
    const { chunk } = chunkAndRegionForPos(pos, this.#circumferenceM);
    const prev = this.#activeChunk;
    this.#activeChunk = chunk;
    this.#regions = neighborRegionCoords(pos, this.#circumferenceM);
    this.#netHost?.post({
      type: 'se:setPosition',
      id: this.#netClientId,
      pos: { ts0: pos.ts0, s: pos.s, u: pos.u, h: pos.h },
    });
    if (
      !prev ||
      prev.chunkX !== chunk.chunkX ||
      prev.chunkY !== chunk.chunkY ||
      prev.chunkZ !== chunk.chunkZ
    ) {
      this.#emitStatus();
    }
    return chunk;
  }

  setHideAgents(hide: boolean): void {
    if (this.#stopped) return;
    const next = Boolean(hide);
    if (next === this.#hideAgents) return;
    const reShowing = this.#hideAgents && !next;
    this.#hideAgents = next;
    if (reShowing) {
      // Rewind chunk cursors so previously filtered agent ops can pull cleanly without duplicating seen seqs.
      this.#chunkCursors.clear();
    }
    this.#lastNotice = next ? 'Hiding AI explorer edits.' : 'Showing AI explorer edits.';
    this.#netHost?.post({
      type: 'se:setHideAgents',
      id: this.#netClientId,
      hide: this.#hideAgents,
    });
    this.#emitDelta({ reason: 'filter' });
    this.#emitStatus();
  }

  /** Validates a dig/build op, applies it to the local overlay, and queues it for /w/ sync. */
  submitEdit(input: SharedEditOpInput): SubmitEditClientResult {
    if (this.#stopped) return { ok: false, error: 'shared-edits client is stopped' };
    const generatedId = `ed-${this.#now().toString(36)}-${this.#opCounter++}`;
    const validated = validateClientSharedEditOp(input, this.#circumferenceM, {
      authorId: this.#ownership.authorId,
      clientOpId: generatedId,
      simTimeS: 0,
      fallbackChunk: this.#activeChunk,
      fallbackRs: this.#regions[0]?.rs ?? 0,
      fallbackRu: this.#regions[0]?.ru ?? 0,
    });
    if (!validated.ok) {
      this.#lastNotice = `Rejected locally: ${validated.error}`;
      this.#emitStatus();
      return { ok: false, error: validated.error };
    }

    const op: CanonicalSharedEditOp = validated.value;
    if ('pos' in op.payload && op.payload.pos) {
      const stripCheck = isPosOnOneillWindowStrip(op.payload.pos, {
        ends: this.#ends,
        bands: this.#bands,
        generator: this.#generator,
        circumferenceM: this.#circumferenceM,
      });
      if (stripCheck.onWindow) {
        const msg = `Blocked: O'Neill glass Window Strip ${stripCheck.stripIndex}/${stripCheck.pairCount} — move onto a solid Land Strip to dig or place structures.`;
        this.#lastNotice = msg;
        this.#emitStatus();
        return { ok: false, error: msg };
      }
    }
    const existing = this.#optimistic.get(op.clientOpId) ?? this.#confirmed.get(op.clientOpId);
    if (existing) {
      return { ok: true, entry: existing, queuedForNetwork: false };
    }

    const networkActive = this.isNetworkEnabled();
    const entry: SharedEditOverlayEntry = {
      ...op,
      state: networkActive ? 'pending' : 'confirmed',
      seq: null,
      createdAt: this.#now(),
    };

    if (networkActive) {
      this.#optimistic.set(entry.clientOpId, entry);
      if (this.#pendingQueue.length >= this.#maxPendingOps) {
        const dropped = this.#pendingQueue.shift();
        if (dropped) this.#optimistic.delete(dropped.entry.clientOpId);
      }
      this.#pendingQueue.push({
        ringKey: this.#ringKey,
        entry,
        attempts: 0,
        nextAttemptMs: this.#now(),
      });
      this.#netHost?.post({
        type: 'se:submitOp',
        id: this.#netClientId,
        input,
        clientOpId: entry.clientOpId,
        createdAt: entry.createdAt,
      });
    } else {
      // Untouched `/r/` ring: keep pure local overlay with strictly zero network requests.
      this.#confirmed.set(entry.clientOpId, entry);
    }

    this.#lastNotice = null;
    this.#emitDelta({ reason: 'optimistic', op: entry });
    this.#emitStatus();
    return { ok: true, entry, queuedForNetwork: networkActive };
  }

  /**
   * Flushes queued optimistic edits to `POST /_/w/:ringKey/edits`.
   * Rolls back optimistic deltas immediately on `403` (`protected_zone` / `forbidden_owner`),
   * `409` (`conflict`), or `400`/`422`; retries transient `429`/`5xx` with capped backoff.
   */
  async flushQueue(): Promise<{
    sent: number;
    rolledBack: number;
    retried: number;
    remaining: number;
  }> {
    if (!this.isNetworkEnabled() || !this.isOnline() || this.#flushing) {
      return { sent: 0, rolledBack: 0, retried: 0, remaining: this.#pendingQueue.length };
    }
    const host = this.#ensureWorker();
    if (host) {
      return this.#requestWorker(
        (reqId) => host.post({ type: 'se:flushQueue', id: this.#netClientId, reqId }),
        { sent: 0, rolledBack: 0, retried: 0, remaining: this.#pendingQueue.length },
      );
    }
    const fetchFn = this.#fetchFn;
    if (!fetchFn) {
      return { sent: 0, rolledBack: 0, retried: 0, remaining: this.#pendingQueue.length };
    }

    this.#flushing = true;
    let sent = 0;
    let rolledBack = 0;
    let retried = 0;

    try {
      let i = 0;
      while (i < this.#pendingQueue.length && !this.#stopped) {
        const item = this.#pendingQueue[i];
        if (!item) break;
        // Another command may have arrived while the previous POST was in flight.
        if (item.nextAttemptMs > this.#now()) {
          i++;
          continue;
        }
        const url = `${this.#origin}${SHARED_EDITS_ENDPOINT_PREFIX}${encodeURIComponent(item.ringKey)}/edits`;
        const wiredAuthorId = wireAuthorId(item.entry.authorId);
        const body = {
          kind: item.entry.kind,
          action: item.entry.action,
          entityId: item.entry.entityId,
          clientOpId: item.entry.clientOpId,
          ...(wiredAuthorId ? { authorId: wiredAuthorId, authorKind: item.entry.authorKind } : {}),
          simTimeS: item.entry.simTimeS,
          chunkX: item.entry.chunk.chunkX,
          chunkY: item.entry.chunk.chunkY,
          chunkZ: item.entry.chunk.chunkZ,
          rs: item.entry.rs,
          ru: item.entry.ru,
          payload: item.entry.payload,
        };

        try {
          const res = await fetchFn(url, {
            method: 'POST',
            credentials: 'same-origin',
            headers: jsonHeadersWithRingSpec(this.#specHeaders.get(item.ringKey)),
            body: JSON.stringify(body),
          });
          if (this.#stopped || this.#ringKey !== item.ringKey) break;
          const idx = this.#pendingQueue.indexOf(item);
          if (idx === -1) continue;

          if (res.ok) {
            let rawAck: unknown = null;
            try {
              rawAck = await res.json();
            } catch {
              // Tolerate minimal 200 responses.
            }
            if (this.#stopped || this.#ringKey !== item.ringKey) break;
            const liveIdx = this.#pendingQueue.indexOf(item);
            if (liveIdx === -1) continue;
            this.#pendingQueue.splice(liveIdx, 1);
            this.#optimistic.delete(item.entry.clientOpId);
            const { confirmed, seq, authorChanged } = applyVerifiedWriteAck(
              item.entry,
              rawAck,
              this.#hasCustomFetch || isTrustedSameOrigin(this.#origin),
              this.#ownership,
              this.#pendingQueue,
              this.#optimistic,
              this.#confirmed,
            );
            if (seq !== null) addBoundedSeq(this.#seenSeqs, seq);
            if (authorChanged) this.#emitStatus();
            this.#lastNotice = null;
            sent += 1;
            safeObsCount('shared_edits.confirmed', 1);
            this.#emitDelta({ reason: 'confirmed', op: confirmed });
            continue;
          }

          let code = '';
          let errMsg = `HTTP ${res.status}`;
          try {
            const errJson: unknown = await res.json();
            if (errJson && typeof errJson === 'object' && !Array.isArray(errJson)) {
              const rec = errJson as Record<string, unknown>;
              const rawCode = ownProp(rec, 'code');
              const rawError = ownProp(rec, 'error');
              if (typeof rawCode === 'string') code = rawCode;
              if (typeof rawError === 'string') errMsg = rawError;
            }
          } catch {
            // Keep HTTP status fallback.
          }
          if (this.#stopped || this.#ringKey !== item.ringKey) break;
          const errIdx = this.#pendingQueue.indexOf(item);
          if (errIdx === -1) continue;

          if (isPermanentRejectStatus(res.status)) {
            this.#pendingQueue.splice(errIdx, 1);
            this.#optimistic.delete(item.entry.clientOpId);
            this.#rolledBackCount += 1;
            rolledBack += 1;
            const notice = formatRejectNotice(res.status, code, errMsg);
            this.#lastNotice = notice;
            safeObsCount('shared_edits.rolled_back', 1);
            this.#emitDelta({
              reason: 'rollback',
              op: item.entry,
              code: code || `http_${res.status}`,
              status: res.status,
              message: notice,
            });
            continue;
          }

          item.attempts += 1;
          retried += 1;
          if (item.attempts >= this.#maxAttempts) {
            this.#pendingQueue.splice(errIdx, 1);
            this.#optimistic.delete(item.entry.clientOpId);
            this.#rolledBackCount += 1;
            rolledBack += 1;
            const notice = `Rolled back after retries: ${errMsg}`;
            this.#lastNotice = notice;
            this.#emitDelta({
              reason: 'rollback',
              op: item.entry,
              code: 'retry_exhausted',
              status: res.status,
              message: notice,
            });
          } else {
            const expDelay = Math.min(
              MAX_BACKOFF_MS,
              this.#baseBackoffMs * 2 ** (item.attempts - 1),
            );
            const retryAfter = parseRetryAfterMs(res, this.#baseBackoffMs);
            const delay = retryAfter !== null ? Math.max(expDelay, retryAfter) : expDelay;
            item.nextAttemptMs = this.#now() + delay;
            this.#lastNotice = `Retrying edit (${errMsg})...`;
            i = errIdx + 1;
          }
        } catch (err) {
          if (this.#stopped || this.#ringKey !== item.ringKey) break;
          const catchIdx = this.#pendingQueue.indexOf(item);
          if (catchIdx === -1) continue;
          item.attempts += 1;
          retried += 1;
          const msg = err instanceof Error ? err.message : 'network error';
          if (item.attempts >= this.#maxAttempts) {
            this.#pendingQueue.splice(catchIdx, 1);
            this.#optimistic.delete(item.entry.clientOpId);
            this.#rolledBackCount += 1;
            rolledBack += 1;
            this.#lastNotice = `Rolled back: ${msg}`;
            this.#emitDelta({
              reason: 'rollback',
              op: item.entry,
              code: 'network_failed',
              status: 0,
              message: this.#lastNotice,
            });
          } else {
            const delay = Math.min(MAX_BACKOFF_MS, this.#baseBackoffMs * 2 ** (item.attempts - 1));
            item.nextAttemptMs = this.#now() + delay;
            this.#lastNotice = `Offline — edit queued (${msg}).`;
            i = catchIdx + 1;
          }
        }
      }
    } finally {
      this.#flushing = false;
      this.#emitStatus();
    }

    return { sent, rolledBack, retried, remaining: this.#pendingQueue.length };
  }

  /** Pull a 32 m chunk snapshot or a region delta through the same validated worker path. */
  async pullChunk(chunk: EditTarget): Promise<ReadPage> {
    const key = editReadPath(chunk);
    if (!key) return { applied: 0, nextSeq: 0 };
    const cursor = this.#chunkCursors.since(key);
    if (!this.isNetworkEnabled() || !this.isOnline()) {
      return { applied: 0, nextSeq: cursor };
    }
    const host = this.#ensureWorker();
    if (host) {
      return this.#requestWorker(
        (reqId) => host.post({ type: 'se:pullChunk', id: this.#netClientId, reqId, coord: chunk }),
        { applied: 0, nextSeq: cursor },
      );
    }
    const fetchFn = this.#fetchFn;
    if (!fetchFn) return { applied: 0, nextSeq: cursor };

    const pullRingKey = this.#ringKey;
    const qs = new URLSearchParams({ since: String(cursor) });
    if (this.#hideAgents) qs.set('hideAgents', '1');
    const url =
      `${this.#origin}${SHARED_EDITS_ENDPOINT_PREFIX}${encodeURIComponent(pullRingKey)}` +
      `/edits/${key}?${qs.toString()}`;

    let res: Response;
    try {
      res = await fetchFn(url, { method: 'GET', credentials: 'same-origin' });
    } catch (err) {
      this.#lastNotice = err instanceof Error ? err.message : 'network error';
      this.#emitStatus();
      return { applied: 0, nextSeq: cursor, retryAfterMs: 0 };
    }
    if (!res.ok) {
      this.#lastNotice = `Chunk sync HTTP ${res.status}`;
      this.#emitStatus();
      const failure = readFailure(res.status, res.headers?.get?.('Retry-After'));
      return { applied: 0, nextSeq: cursor, ...failure };
    }

    let rawJson: unknown;
    try {
      rawJson = await res.json();
    } catch {
      rawJson = null;
    }
    if (this.#stopped || this.#ringKey !== pullRingKey) {
      return { applied: 0, nextSeq: cursor };
    }
    const dataObj =
      rawJson && typeof rawJson === 'object' && !Array.isArray(rawJson)
        ? (rawJson as Record<string, unknown>)
        : null;
    if (!dataObj) {
      this.#lastNotice = 'Invalid chunk JSON';
      this.#emitStatus();
      return { applied: 0, nextSeq: cursor, retryAfterMs: 0 };
    }

    if (
      applySyncViewerAuthor(
        dataObj,
        this.#hasCustomFetch || isTrustedSameOrigin(this.#origin),
        this.#ownership,
        this.#pendingQueue,
        this.#optimistic,
        this.#confirmed,
      )
    ) {
      this.#emitStatus();
    }

    let applied = 0;
    let nextCursor = cursor;
    const rawOps = ownProp(dataObj, 'ops');
    const ops = Array.isArray(rawOps) ? rawOps : [];
    for (const raw of ops) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
      const rec = raw as Record<string, unknown>;
      const rawSeq = ownProp(rec, 'seq');
      const seq = typeof rawSeq === 'number' && Number.isSafeInteger(rawSeq) ? rawSeq : null;
      if (seq !== null && seq > nextCursor) nextCursor = seq;
      if (seq !== null && this.#seenSeqs.has(seq)) continue;
      const rawClientOpId = ownProp(rec, 'clientOpId');
      const clientOpId = typeof rawClientOpId === 'string' ? rawClientOpId : '';
      if (!clientOpId) continue;
      const rawAuthorId = ownProp(rec, 'authorId');
      const rawSimTimeS = ownProp(rec, 'simTimeS');
      const rawRs = ownProp(rec, 'rs');
      const rawRu = ownProp(rec, 'ru');
      const rawCreatedAt = ownProp(rec, 'createdAt');
      const validated = validateClientSharedEditOp(
        rec as unknown as SharedEditOpInput,
        this.#circumferenceM,
        {
          authorId: typeof rawAuthorId === 'string' ? rawAuthorId : 'remote',
          clientOpId,
          simTimeS: typeof rawSimTimeS === 'number' ? rawSimTimeS : 0,
          fallbackChunk: 'rs' in chunk ? null : chunk,
          fallbackRs: typeof rawRs === 'number' ? rawRs : (this.#regions[0]?.rs ?? 0),
          fallbackRu: typeof rawRu === 'number' ? rawRu : (this.#regions[0]?.ru ?? 0),
        },
      );
      if (!validated.ok) continue;
      const entry: SharedEditOverlayEntry = {
        ...validated.value,
        state: 'confirmed',
        seq,
        createdAt:
          typeof rawCreatedAt === 'number' && Number.isFinite(rawCreatedAt)
            ? rawCreatedAt
            : this.#now(),
      };
      if (seq !== null) addBoundedSeq(this.#seenSeqs, seq);
      if (!keepOp(entry, this.#confirmed, this.#optimistic, (d) => this.#emitDelta(d))) continue;
      if (!this.#hideAgents || entry.authorKind !== 'agent') {
        applied += 1;
        this.#emitDelta({ reason: 'remote', op: entry });
      }
    }

    const rawNextSeq = ownProp(dataObj, 'nextSeq');
    if (typeof rawNextSeq === 'number' && Number.isSafeInteger(rawNextSeq)) {
      nextCursor = Math.max(nextCursor, rawNextSeq);
    }
    this.#chunkCursors.advance(key, nextCursor);
    this.#emitStatus();
    const hasMore = 'rs' in chunk && ownProp(dataObj, 'hasMore') === true && nextCursor > cursor;
    return { applied, nextSeq: nextCursor, ...(hasMore && { hasMore }) };
  }

  /** Undoes the local author's latest edit: cancels it if still queued, else drops it locally. */
  undoLastLocalOp(): SharedEditOverlayEntry | null {
    if (this.#stopped) return null;
    // Prefer undoing the newest pending optimistic edit first.
    for (let i = this.#pendingQueue.length - 1; i >= 0; i--) {
      const item = this.#pendingQueue[i];
      if (item && item.entry.authorId === this.#ownership.authorId) {
        this.#pendingQueue.splice(i, 1);
        this.#optimistic.delete(item.entry.clientOpId);
        this.#rolledBackCount += 1;
        this.#lastNotice = `Undid pending ${item.entry.kind} edit (${item.entry.entityId}).`;
        this.#emitDelta({
          reason: 'rollback',
          op: item.entry,
          code: 'local_undo',
          message: this.#lastNotice,
        });
        this.#emitStatus();
        this.#netHost?.post({ type: 'se:undoLast', id: this.#netClientId });
        return item.entry;
      }
    }

    // Otherwise undo the most recent confirmed local edit by this author.
    let newest: SharedEditOverlayEntry | null = null;
    for (const op of this.#confirmed.values()) {
      if (op.authorId !== this.#ownership.authorId) continue;
      if (!newest || op.createdAt >= newest.createdAt) newest = op;
    }
    if (!newest) return null;

    this.#confirmed.delete(newest.clientOpId);
    this.#rolledBackCount += 1;
    this.#lastNotice = `Undid local ${newest.kind} edit (${newest.entityId}).`;
    this.#emitDelta({
      reason: 'rollback',
      op: newest,
      code: 'local_undo',
      message: this.#lastNotice,
    });
    this.#emitStatus();
    this.#netHost?.post({ type: 'se:undoLast', id: this.#netClientId });
    return newest;
  }

  /**
   * 1-action rollback of all cached/pending edits by `authorId` (defaults to current local author),
   * and notifies `POST /_/w/:ringKey/edits/rollback` when on a `/w/<ring>` shared world.
   */
  async rollbackAuthorEdits(
    authorId = this.#ownership.authorId,
  ): Promise<{ readonly removedLocal: number; readonly serverSynced: boolean }> {
    if (this.#stopped || typeof authorId !== 'string') {
      return { removedLocal: 0, serverSynced: false };
    }
    const target = authorId.trim();
    if (!target) return { removedLocal: 0, serverSynced: false };

    let removedLocal = 0;
    for (let i = this.#pendingQueue.length - 1; i >= 0; i--) {
      const item = this.#pendingQueue[i];
      if (item && item.entry.authorId === target) {
        this.#pendingQueue.splice(i, 1);
        this.#optimistic.delete(item.entry.clientOpId);
        removedLocal += 1;
      }
    }
    for (const [k, op] of Array.from(this.#confirmed.entries())) {
      if (op.authorId === target) {
        this.#confirmed.delete(k);
        removedLocal += 1;
      }
    }

    const rollbackRingKey = this.#ringKey;
    const host = this.#ensureWorker();
    if (host) {
      return this.#requestWorker(
        (reqId) =>
          host.post({ type: 'se:rollbackAuthor', id: this.#netClientId, reqId, authorId: target }),
        { removedLocal, serverSynced: false },
      );
    }
    let serverSynced = false;
    if (this.isNetworkEnabled() && this.isOnline() && this.#fetchFn) {
      const url = `${this.#origin}${SHARED_EDITS_ENDPOINT_PREFIX}${encodeURIComponent(rollbackRingKey)}/edits/rollback`;
      try {
        const res = await this.#fetchFn(url, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ authorId: wireAuthorId(target) }),
        });
        serverSynced = res.ok;
      } catch {
        serverSynced = false;
      }
    }
    if (this.#stopped || this.#ringKey !== rollbackRingKey) {
      return { removedLocal, serverSynced };
    }

    this.#chunkCursors.clear();
    if (removedLocal > 0) this.#rolledBackCount += removedLocal;
    this.#lastNotice =
      removedLocal > 0
        ? `Rolled back ${removedLocal} edit${removedLocal === 1 ? '' : 's'} by ${target}.`
        : `No local edits to roll back for ${target}.`;
    this.#emitDelta({ reason: 'rollback', code: 'author_rollback', message: this.#lastNotice });
    this.#emitStatus();
    return { removedLocal, serverSynced };
  }

  async syncNow(): Promise<{ sent: number; applied: number; rolledBack: number }> {
    if (this.#stopped) return { sent: 0, applied: 0, rolledBack: 0 };
    safeCall(() => this.setPosition(this.#readPos?.()));
    if (!this.isNetworkEnabled() || !this.isOnline()) {
      return { sent: 0, applied: 0, rolledBack: 0 };
    }
    const host = this.#ensureWorker();
    if (host) {
      // setPosition (or worker init) already sent the sampled chunk.
      return this.#requestWorker(
        (reqId) => host.post({ type: 'se:syncNow', id: this.#netClientId, reqId, pos: null }),
        { sent: 0, applied: 0, rolledBack: 0 },
      );
    }
    const flushed = await this.flushQueue();
    if (this.#pulling || this.#stopped || !this.#activeChunk) {
      return { sent: flushed.sent, applied: 0, rolledBack: flushed.rolledBack };
    }
    this.#pulling = true;
    let applied = 0;
    try {
      const pulled = await this.pullChunk(this.#activeChunk);
      applied = pulled.applied;
    } finally {
      this.#pulling = false;
    }
    return { sent: flushed.sent, applied, rolledBack: flushed.rolledBack };
  }

  start(): void {
    if (this.#stopped || this.#started) return;
    this.#started = true;
    this.#offReports = onReportsChanged(() => this.#emitDelta({ reason: 'filter' }));
    safeCall(() => this.#doc?.addEventListener('visibilitychange', this.#onVisibilityChange));
    safeCall(() => this.#win?.addEventListener('online', this.#onOnline));
    safeCall(() => this.#win?.addEventListener('offline', this.#onOffline));
    const host = this.#ensureWorker();
    if (this.#pollIntervalMs > 0) {
      this.#offRefresh = regionRefresh.register({
        store: 'edits',
        interval: this.#pollIntervalMs,
        ring: () => this.#ringKey,
        targets: () => (this.#sharedMode ? this.#regions : []),
        pull: async (coord) => {
          const ring = this.#ringKey;
          if (this.#doc?.visibilityState !== 'hidden')
            return readEditPages(
              () => this.pullChunk(coord),
              () => this.#ringKey === ring,
            );
        },
        maintain: () => {
          if (!this.#sharedMode || this.#doc?.visibilityState === 'hidden') return;
          if (this.#pendingQueue.length) void this.flushQueue();
          if (!this.#readPos) return;
          const previous = this.#activeChunk && chunkKey(this.#activeChunk);
          safeCall(() => this.setPosition(this.#readPos?.()));
          const chunk = this.#activeChunk;
          if (chunk && previous !== chunkKey(chunk)) void this.pullChunk(chunk);
        },
      });
    }
    if (host) {
      host.post({
        type: 'se:visibility',
        id: this.#netClientId,
        hidden: this.#doc?.visibilityState === 'hidden',
      });
      host.post({ type: 'se:start', id: this.#netClientId });
      this.#emitStatus();
      return;
    }
    this.#emitStatus();
    if (this.isNetworkEnabled()) {
      void this.syncNow();
    }
  }

  stop(): void {
    if (this.#stopped) return;
    this.#stopped = true;
    this.#started = false;
    this.#offReports?.();
    this.#offRefresh?.();
    this.#offRefresh = undefined;
    safeCall(() => this.#doc?.removeEventListener('visibilitychange', this.#onVisibilityChange));
    safeCall(() => this.#win?.removeEventListener('online', this.#onOnline));
    safeCall(() => this.#win?.removeEventListener('offline', this.#onOffline));
    if (this.#netHost) {
      safeCall(this.#unsubNetHost);
      this.#unsubNetHost = null;
      this.#netHost.post({ type: 'se:stop', id: this.#netClientId });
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
    this.#emitStatus();
  }

  #emitDelta(partial: Omit<SharedEditDeltaEventDetail, 'ringKey' | 'activeCount'>): void {
    if (!this.#onDelta || (partial.op && this.#reported(partial.op))) return;
    try {
      this.#onDelta({
        ...partial,
        ringKey: this.#ringKey,
        activeCount: this.activeOps().length,
      });
    } catch {
      // Isolate consumer callback errors.
    }
  }

  #emitStatus(): void {
    if (!this.#onStatusChange) return;
    try {
      this.#onStatusChange(this.status());
    } catch {
      // Isolate status callback errors.
    }
  }
}

export function createSharedEditsClient(opts: SharedEditsClientOptions = {}): SharedEditsClient {
  return new SharedEditsClient(opts);
}

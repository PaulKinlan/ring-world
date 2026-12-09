// Phase-1 shared-world async HTTP sync client:
//   - Cursor-based `GET /_/w/:ringKey/region/:rs/:ru?since=&limit=&hideAgents=1` polling
//   - Bounded idempotent `clientOpId` retry queue to `POST /_/w/:ringKey/ops`
//   - Strict zero-network guarantee on untouched `/r/` worlds unless explicitly opted in
//   - Human-sovereignty `hideAgents` filter + offline/visibility pause + clean teardown
import type { RingPos } from '@arcward/core';
import { obs } from '@arcward/obs';
import {
  neighborRegionCoords,
  regionCoordForPos,
  regionKey,
  SHARED_WORLD_ENDPOINT_PREFIX,
  type SharedWorldOpKind,
  type SharedWorldOpRecord,
  type SharedWorldOpSubmission,
  type SharedWorldRegionCoord,
  type SharedWorldRegionPage,
  type SharedWorldSyncStatus,
} from './types.ts';

const DEFAULT_POLL_INTERVAL_MS = 15_000;
const MIN_POLL_INTERVAL_MS = 1_000;
const MAX_POLL_INTERVAL_MS = 300_000;
const DEFAULT_PAGE_LIMIT = 100;
const DEFAULT_MAX_PAGES_PER_PULL = 10;
const DEFAULT_MAX_PENDING_OPS = 128;
const DEFAULT_MAX_ATTEMPTS = 8;
const DEFAULT_BASE_BACKOFF_MS = 1_000;
const MAX_BACKOFF_MS = 60_000;

export interface SharedWorldRejectedOp {
  readonly op: SharedWorldOpSubmission;
  readonly status: number;
  readonly reason: string;
}

export interface SharedWorldSyncClientOptions {
  /** Base origin for collector API calls. Default `location.origin` (or `''` for relative URLs). */
  readonly origin?: string;
  /** Initial canonical ring key (e.g. `amber-hollow`). */
  readonly ringKey?: string;
  /** Ring circumference in metres for Level-5 `2,048 m` region wrapping. */
  readonly circumferenceM?: number;
  /** True when the session is on a `/w/<ring>` shared world. Default `false` (strict `/r/` silence). */
  readonly sharedMode?: boolean;
  /** Explicit opt-in allowing sync on `/r/` worlds (tests / preview tooling). Default `false`. */
  readonly allowOnUntouched?: boolean;
  /** Initial human-sovereignty toggle hiding AI explorer ops (`hideAgents=1`). Default `false`. */
  readonly hideAgents?: boolean;
  /** Polling cadence in ms (clamped to `1s..300s`). Default `15000`. */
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
  /** Called whenever a queued outgoing op is permanently rejected (`400`/`403`/`409`/`413`/`415`). */
  readonly onOpRejected?: (info: SharedWorldRejectedOp) => void;
  /** Called whenever client status changes. */
  readonly onStatusChange?: (status: SharedWorldSyncStatus) => void;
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
    return trimmed === 'null' ? '' : trimmed;
  }
  try {
    const origin = globalThis.location?.origin;
    return typeof origin === 'string' && origin !== 'null' ? origin.replace(/\/+$/, '') : '';
  } catch {
    return '';
  }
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

function isValidRemoteOp(raw: unknown): raw is SharedWorldOpRecord {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return false;
  const r = raw as Record<string, unknown>;
  return (
    typeof r.seq === 'number' &&
    Number.isSafeInteger(r.seq) &&
    r.seq >= 1 &&
    typeof r.ringKey === 'string' &&
    r.ringKey.length > 0 &&
    typeof r.rs === 'number' &&
    Number.isSafeInteger(r.rs) &&
    typeof r.ru === 'number' &&
    Number.isSafeInteger(r.ru) &&
    (r.kind === 'cairn' ||
      r.kind === 'echo-stone' ||
      r.kind === 'marking' ||
      r.kind === 'craft-ghost') &&
    typeof r.action === 'string' &&
    typeof r.entityId === 'string' &&
    typeof r.clientOpId === 'string' &&
    typeof r.authorId === 'string' &&
    (r.authorKind === 'human' || r.authorKind === 'agent') &&
    typeof r.simTimeS === 'number' &&
    Number.isFinite(r.simTimeS) &&
    typeof r.createdAt === 'number' &&
    Number.isFinite(r.createdAt) &&
    typeof r.payload === 'object' &&
    r.payload !== null &&
    !Array.isArray(r.payload)
  );
}

export type RemoteOpListener = (op: SharedWorldOpRecord) => void;

export class SharedWorldSyncClient {
  readonly #origin: string;
  readonly #allowOnUntouched: boolean;
  readonly #pollIntervalMs: number;
  readonly #pageLimit: number;
  readonly #maxPagesPerPull: number;
  readonly #maxPendingOps: number;
  readonly #maxAttempts: number;
  readonly #baseBackoffMs: number;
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
  readonly #onStatusChange?: (status: SharedWorldSyncStatus) => void;

  #ringKey: string;
  #circumferenceM: number;
  #sharedMode: boolean;
  #hideAgents: boolean;
  #activePos: RingPos | null = null;
  #activeRegions: SharedWorldRegionCoord[] = [];
  #started = false;
  #stopped = false;
  #pollTimer: ReturnType<typeof setInterval> | null = null;
  #flushing = false;
  #pulling = false;
  #appliedCount = 0;
  #lastError: string | null = null;

  readonly #cursors = new Map<string, number>();
  readonly #seenClientOpIds = new Set<string>();
  readonly #seenSeqs = new Set<number>();
  readonly #pending: PendingOpEntry[] = [];
  readonly #listeners = new Set<RemoteOpListener>();

  readonly #onVisibilityChange = (): void => {
    if (this.#stopped) return;
    if (this.#doc?.visibilityState === 'visible') {
      void this.syncNow();
    }
  };

  readonly #onOnline = (): void => {
    if (this.#stopped) return;
    // Reset retry backoffs immediately when connectivity returns.
    const t = this.#now();
    for (const item of this.#pending) item.nextAttemptMs = t;
    this.#emitStatus();
    void this.syncNow();
  };

  readonly #onOffline = (): void => {
    if (this.#stopped) return;
    this.#emitStatus();
  };

  constructor(opts: SharedWorldSyncClientOptions = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    this.#origin = normalizeOrigin(safeOpts.origin);
    this.#ringKey =
      typeof safeOpts.ringKey === 'string' ? safeOpts.ringKey.trim().toLowerCase() : '';
    this.#circumferenceM =
      typeof safeOpts.circumferenceM === 'number' &&
      Number.isFinite(safeOpts.circumferenceM) &&
      safeOpts.circumferenceM > 0
        ? safeOpts.circumferenceM
        : 0;
    this.#sharedMode = Boolean(safeOpts.sharedMode);
    this.#allowOnUntouched = Boolean(safeOpts.allowOnUntouched);
    this.#hideAgents = Boolean(safeOpts.hideAgents);
    this.#pollIntervalMs = clampInt(
      safeOpts.pollIntervalMs,
      DEFAULT_POLL_INTERVAL_MS,
      MIN_POLL_INTERVAL_MS,
      MAX_POLL_INTERVAL_MS,
    );
    this.#pageLimit = clampInt(safeOpts.pageLimit, DEFAULT_PAGE_LIMIT, 1, 200);
    this.#maxPagesPerPull = clampInt(safeOpts.maxPagesPerPull, DEFAULT_MAX_PAGES_PER_PULL, 1, 50);
    this.#maxPendingOps = clampInt(safeOpts.maxPendingOps, DEFAULT_MAX_PENDING_OPS, 1, 1024);
    this.#maxAttempts = clampInt(safeOpts.maxAttempts, DEFAULT_MAX_ATTEMPTS, 1, 32);
    this.#baseBackoffMs = clampInt(
      safeOpts.baseBackoffMs,
      DEFAULT_BASE_BACKOFF_MS,
      10,
      MAX_BACKOFF_MS,
    );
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
    if (typeof safeOpts.onStatusChange === 'function')
      this.#onStatusChange = safeOpts.onStatusChange;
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

  status(): SharedWorldSyncStatus {
    return {
      active: this.#started && !this.#stopped && this.isNetworkEnabled(),
      sharedMode: this.#sharedMode,
      ringKey: this.#ringKey,
      region: this.#activeRegions[0] ?? null,
      hideAgents: this.#hideAgents,
      pendingCount: this.#pending.length,
      appliedCount: this.#appliedCount,
      online: this.isOnline(),
      lastError: this.#lastError,
    };
  }

  onRemoteOp(listener: RemoteOpListener): () => void {
    if (typeof listener !== 'function') return () => {};
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  /** Switches active ring metadata, resetting region cursors and ring-local dedupe sets. */
  setRing(ringKey: string, circumferenceM: number, sharedMode?: boolean): void {
    if (this.#stopped) return;
    const nextKey = typeof ringKey === 'string' ? ringKey.trim().toLowerCase() : '';
    const nextCirc =
      typeof circumferenceM === 'number' && Number.isFinite(circumferenceM) && circumferenceM > 0
        ? circumferenceM
        : 0;
    const nextShared = sharedMode !== undefined ? Boolean(sharedMode) : this.#sharedMode;
    const ringChanged = nextKey !== this.#ringKey || nextShared !== this.#sharedMode;
    this.#ringKey = nextKey;
    this.#circumferenceM = nextCirc;
    this.#sharedMode = nextShared;
    if (ringChanged) {
      this.#cursors.clear();
      this.#seenClientOpIds.clear();
      this.#seenSeqs.clear();
      this.#activeRegions =
        this.#activePos && this.#circumferenceM > 0
          ? neighborRegionCoords(this.#activePos, this.#circumferenceM)
          : [];
      this.#lastError = null;
      this.#emitStatus();
    }
  }

  /** Updates the player's world position to track active `(rs, ru)` and border neighbors. */
  setPosition(pos: Readonly<RingPos> | null | undefined): SharedWorldRegionCoord | null {
    if (this.#stopped || !pos || this.#circumferenceM <= 0) return null;
    this.#activePos = { ts0: pos.ts0, s: pos.s, u: pos.u, h: pos.h };
    const next = neighborRegionCoords(this.#activePos, this.#circumferenceM);
    const prevPrimary = this.#activeRegions[0] ?? null;
    const nextPrimary = next[0] ?? null;
    this.#activeRegions = next;
    if (prevPrimary?.rs !== nextPrimary?.rs || prevPrimary?.ru !== nextPrimary?.ru) {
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
    this.#emitStatus();
  }

  /**
   * Queues an idempotent outgoing op for `POST /_/w/:ringKey/ops`.
   * Returns `false` without network I/O when dormant (e.g. untouched `/r/` ring) or duplicate.
   */
  enqueueOp(op: SharedWorldOpSubmission): boolean {
    if (!this.isNetworkEnabled()) return false;
    if (!op || typeof op !== 'object' || typeof op.clientOpId !== 'string' || !op.clientOpId) {
      return false;
    }
    if (this.#seenClientOpIds.has(op.clientOpId)) return false;
    if (
      this.#pending.some((p) => p.ringKey === this.#ringKey && p.op.clientOpId === op.clientOpId)
    ) {
      return false;
    }
    if (this.#pending.length >= this.#maxPendingOps) {
      this.#pending.shift();
    }
    this.#pending.push({
      ringKey: this.#ringKey,
      op,
      attempts: 0,
      nextAttemptMs: this.#now(),
    });
    this.#emitStatus();
    return true;
  }

  /** Flushes due outgoing ops to `POST /_/w/:ringKey/ops`, preserving retry backoff on transient errors. */
  async flushQueue(): Promise<{ sent: number; failed: number; remaining: number }> {
    if (!this.isNetworkEnabled() || !this.isOnline() || this.#flushing) {
      return { sent: 0, failed: 0, remaining: this.#pending.length };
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
        try {
          const res = await fetchFn(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(entry.op),
          });
          if (res.ok) {
            this.#pending.splice(i, 1);
            this.#seenClientOpIds.add(entry.op.clientOpId);
            this.#lastError = null;
            sent++;
            safeObsCount('shared_world.op_sent', 1);
            continue;
          }
          let reason = `HTTP ${res.status}`;
          try {
            const errJson = (await res.json()) as { error?: unknown };
            if (typeof errJson?.error === 'string') reason = errJson.error;
          } catch {
            // Keep HTTP status fallback.
          }
          if (isPermanentRejection(res.status)) {
            this.#pending.splice(i, 1);
            failed++;
            this.#lastError = reason;
            safeObsCount('shared_world.op_rejected', 1);
            this.#notifyRejected({ op: entry.op, status: res.status, reason });
            continue;
          }
          // Transient 429 / 5xx -> retry with capped exponential backoff.
          entry.attempts += 1;
          failed++;
          this.#lastError = reason;
          if (entry.attempts >= this.#maxAttempts) {
            this.#pending.splice(i, 1);
            this.#notifyRejected({ op: entry.op, status: res.status, reason });
          } else {
            const delay = Math.min(MAX_BACKOFF_MS, this.#baseBackoffMs * 2 ** (entry.attempts - 1));
            entry.nextAttemptMs = this.#now() + delay;
            i++;
          }
        } catch (err) {
          entry.attempts += 1;
          failed++;
          const reason = err instanceof Error ? err.message : 'network error';
          this.#lastError = reason;
          if (entry.attempts >= this.#maxAttempts) {
            this.#pending.splice(i, 1);
            this.#notifyRejected({ op: entry.op, status: 0, reason });
          } else {
            const delay = Math.min(MAX_BACKOFF_MS, this.#baseBackoffMs * 2 ** (entry.attempts - 1));
            entry.nextAttemptMs = this.#now() + delay;
            i++;
          }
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
    const coordKey = regionKey({ rs, ru });
    const startCursor = this.#cursors.get(coordKey) ?? 0;
    if (!this.isNetworkEnabled() || !this.isOnline()) {
      return { applied: 0, nextSeq: startCursor };
    }
    const fetchFn = this.#fetchFn;
    if (!fetchFn) return { applied: 0, nextSeq: startCursor };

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
        this.#emitStatus();
        break;
      }
      if (!res.ok) {
        this.#lastError = `HTTP ${res.status}`;
        this.#emitStatus();
        break;
      }
      let data: Partial<SharedWorldRegionPage>;
      try {
        data = (await res.json()) as Partial<SharedWorldRegionPage>;
      } catch {
        this.#lastError = 'invalid region JSON';
        this.#emitStatus();
        break;
      }
      if (this.#ringKey !== pullRingKey || this.#stopped) break;

      const ops = Array.isArray(data.ops) ? data.ops : [];
      let pageMaxSeq = cursor;
      for (const candidate of ops) {
        if (!isValidRemoteOp(candidate)) continue;
        if (candidate.seq > pageMaxSeq) pageMaxSeq = candidate.seq;
        if (this.#hideAgents && candidate.authorKind === 'agent') continue;
        if (this.#seenSeqs.has(candidate.seq) || this.#seenClientOpIds.has(candidate.clientOpId)) {
          continue;
        }
        this.#seenSeqs.add(candidate.seq);
        this.#seenClientOpIds.add(candidate.clientOpId);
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

      const nextSeq =
        typeof data.nextSeq === 'number' &&
        Number.isSafeInteger(data.nextSeq) &&
        data.nextSeq > pageMaxSeq
          ? data.nextSeq
          : pageMaxSeq;
      cursor = Math.max(cursor, nextSeq);
      this.#cursors.set(coordKey, cursor);
      this.#lastError = null;
      if (!data.hasMore || ops.length === 0) break;
    }

    if (applied > 0) safeObsCount('shared_world.ops_pulled', applied);
    this.#emitStatus();
    return { applied, nextSeq: cursor };
  }

  /** Flushes pending outgoing ops and pulls the active region plus border neighbors. */
  async syncNow(): Promise<{ sent: number; applied: number }> {
    this.#samplePosition();
    if (!this.isNetworkEnabled() || !this.isOnline()) return { sent: 0, applied: 0 };
    const flushed = await this.flushQueue();
    if (this.#pulling || this.#stopped) return { sent: flushed.sent, applied: 0 };

    this.#pulling = true;
    let applied = 0;
    try {
      const regions =
        this.#activeRegions.length > 0
          ? [...this.#activeRegions]
          : [regionCoordForPos(this.#activePos, this.#circumferenceM)];
      for (const coord of regions) {
        if (this.#stopped) break;
        const res = await this.pullRegion(coord.rs, coord.ru);
        applied += res.applied;
      }
    } finally {
      this.#pulling = false;
    }
    return { sent: flushed.sent, applied };
  }

  /** Starts periodic polling and online/visibility listeners (idempotent). */
  start(): void {
    if (this.#stopped || this.#started) return;
    this.#started = true;
    safeCall(() => this.#doc?.addEventListener('visibilitychange', this.#onVisibilityChange));
    safeCall(() => this.#win?.addEventListener('online', this.#onOnline));
    safeCall(() => this.#win?.addEventListener('offline', this.#onOffline));
    this.#pollTimer = setInterval(() => {
      if (this.#stopped) return;
      if (this.#doc?.visibilityState === 'hidden') return;
      void this.syncNow();
    }, this.#pollIntervalMs);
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
    if (this.#pollTimer !== null) {
      clearInterval(this.#pollTimer);
      this.#pollTimer = null;
    }
    safeCall(() => this.#doc?.removeEventListener('visibilitychange', this.#onVisibilityChange));
    safeCall(() => this.#win?.removeEventListener('online', this.#onOnline));
    safeCall(() => this.#win?.removeEventListener('offline', this.#onOffline));
    this.#listeners.clear();
  }

  #samplePosition(): void {
    if (this.#stopped || !this.#readPos) return;
    try {
      const pos = this.#readPos();
      if (pos) this.setPosition(pos);
    } catch {
      // Isolate position sampler throws.
    }
  }

  #notifyRejected(info: SharedWorldRejectedOp): void {
    if (!this.#onOpRejected) return;
    try {
      this.#onOpRejected(info);
    } catch {
      // Isolate rejection observer throws.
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

// Expedition traces (#5986): the collector client. Publishes with an idempotent `traceId`,
// keeps a bounded `localStorage` outbox (<= 4) for safe retry after disconnection, and replaces
// each region's cached traces with the server's moderation-filtered snapshot. A publish only
// counts as shared once the collector confirms it; pending and failed ones never do.
import {
  isValidSharedWorldPos,
  SHARED_WORLD_ENDPOINT_PREFIX,
  type SharedWorldRegionCoord,
} from '../types.ts';
import {
  checkTraceBounds,
  isTraceObjectiveKind,
  isValidTraceId,
  newTraceId,
  sanitizeRegionSnapshot,
  sanitizeTraceRecord,
  TRACE_MAX_MARKERS,
  TRACE_MIN_MARKERS,
  type TraceDraft,
  type TracePublishBody,
  type TraceRecord,
  type TraceRegionSnapshot,
  toPublishBody,
} from './model.ts';

type TracePublishState = 'pending' | 'saved' | 'failed';
export type TraceReportReason = 'offensive' | 'spam' | 'griefing' | 'other';
export const TRACE_REPORT_REASONS: readonly TraceReportReason[] = [
  'offensive',
  'spam',
  'griefing',
  'other',
];

export const TRACE_OUTBOX_MAX = 4;
export const TRACE_OUTBOX_KEY = 'arcward:shared-traces:outbox:v1';
const TRACE_HIDDEN_KEY = 'arcward:shared-traces:hidden:v1';
const MAX_HIDDEN = 128;
const MAX_CACHED_REGIONS = 16;
const REQUEST_TIMEOUT_MS = 15_000;

export interface TraceOutboxEntry {
  readonly traceId: string;
  readonly ringKey: string;
  readonly body: TracePublishBody;
  readonly state: TracePublishState;
  readonly attempts: number;
  readonly queuedAt: number;
  /** Collector error code (or `offline`, `bad_response`) of the last attempt. */
  readonly code?: string;
}

export interface TraceStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

interface TraceClientOptions {
  readonly ringKey: string;
  /** False on `/r/` private worlds: the client then never touches the network. */
  readonly sharedMode: boolean;
  readonly origin?: string;
  readonly fetchFn?: typeof fetch | null;
  readonly storage?: TraceStorage | null;
  readonly now?: () => number;
  readonly onChange?: () => void;
}

type TracePublishResult =
  | { readonly state: 'saved'; readonly trace: TraceRecord; readonly duplicate: boolean }
  | { readonly state: 'pending'; readonly code: string }
  | { readonly state: 'failed'; readonly code: string };

interface TraceActionResult {
  readonly ok: boolean;
  readonly code?: string;
}

export interface TraceClient {
  readonly ringKey: string;
  readonly active: boolean;
  publish(draft: TraceDraft, traceId?: string): Promise<TracePublishResult>;
  /** Re-sends this ring's unconfirmed publishes with their original `traceId`. */
  retryPending(): Promise<number>;
  /** This ring's outbox entries, oldest first. */
  outbox(): readonly TraceOutboxEntry[];
  /** Clears a saved or failed entry from the outbox (pending ones stay until confirmed). */
  clearOutboxEntry(traceId: string): void;
  listRegion(coord: SharedWorldRegionCoord): Promise<TraceRegionSnapshot | null>;
  /** Confirmed traces from the latest region snapshots, minus hidden ones. */
  cachedTraces(): TraceRecord[];
  remove(traceId: string): Promise<TraceActionResult>;
  report(traceId: string, reason: TraceReportReason): Promise<TraceActionResult>;
  /** Hides a trace for this player only, at once and across reloads. */
  hide(traceId: string): void;
  dispose(): void;
}

function own(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function sanitizeBody(raw: unknown): TracePublishBody | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const traceId = own(r, 'traceId');
  const markers = own(r, 'markers');
  const objective = own(r, 'objective');
  if (!isValidTraceId(traceId) || !Array.isArray(markers)) return null;
  if (markers.length < TRACE_MIN_MARKERS || markers.length > TRACE_MAX_MARKERS) return null;
  if (!markers.every((m) => typeof m === 'string' && m.length > 0 && m.length <= 64)) return null;
  if (!objective || typeof objective !== 'object' || Array.isArray(objective)) return null;
  const o = objective as Record<string, unknown>;
  const kind = own(o, 'kind');
  const pos = own(o, 'pos');
  if (!isTraceObjectiveKind(kind) || !isValidSharedWorldPos(pos)) return null;
  return { traceId, markers: markers as string[], objective: { kind, pos } };
}

function sanitizeEntry(raw: unknown): TraceOutboxEntry | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const body = sanitizeBody(own(r, 'body'));
  const ringKey = own(r, 'ringKey');
  const state = own(r, 'state');
  const attempts = own(r, 'attempts');
  const queuedAt = own(r, 'queuedAt');
  const code = own(r, 'code');
  if (!body || own(r, 'traceId') !== body.traceId) return null;
  if (typeof ringKey !== 'string' || ringKey.length === 0 || ringKey.length > 256) return null;
  if (state !== 'pending' && state !== 'saved' && state !== 'failed') return null;
  if (typeof attempts !== 'number' || !Number.isSafeInteger(attempts) || attempts < 0) return null;
  if (typeof queuedAt !== 'number' || !Number.isFinite(queuedAt)) return null;
  return {
    traceId: body.traceId,
    ringKey,
    body,
    state,
    attempts,
    queuedAt,
    ...(typeof code === 'string' && code.length <= 32 ? { code } : {}),
  };
}

function readJson(storage: TraceStorage | null, key: string): unknown {
  if (!storage) return null;
  try {
    const text = storage.getItem(key);
    return text ? (JSON.parse(text) as unknown) : null;
  } catch {
    return null;
  }
}

function writeJson(storage: TraceStorage | null, key: string, value: unknown): void {
  if (!storage) return;
  try {
    storage.setItem(key, JSON.stringify(value));
  } catch {
    // Quota or private-mode failures leave the in-memory copy authoritative.
  }
}

function loadOutbox(storage: TraceStorage | null): TraceOutboxEntry[] {
  const raw = readJson(storage, TRACE_OUTBOX_KEY);
  if (!Array.isArray(raw)) return [];
  const out: TraceOutboxEntry[] = [];
  for (const r of raw.slice(0, TRACE_OUTBOX_MAX)) {
    const e = sanitizeEntry(r);
    if (e && !out.some((x) => x.traceId === e.traceId)) out.push(e);
  }
  return out;
}

function loadHidden(storage: TraceStorage | null): string[] {
  const raw = readJson(storage, TRACE_HIDDEN_KEY);
  if (!Array.isArray(raw)) return [];
  return raw.filter(isValidTraceId).slice(-MAX_HIDDEN);
}

async function readBody(res: Response): Promise<Record<string, unknown> | null> {
  try {
    const json: unknown = await res.json();
    return json && typeof json === 'object' && !Array.isArray(json)
      ? (json as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function errorCode(body: Record<string, unknown> | null, status: number): string {
  const code = body ? own(body, 'code') : undefined;
  return typeof code === 'string' && /^[a-z_]{1,32}$/.test(code) ? code : `http_${status}`;
}

function timeoutSignal(): AbortSignal | undefined {
  try {
    return typeof AbortSignal?.timeout === 'function'
      ? AbortSignal.timeout(REQUEST_TIMEOUT_MS)
      : undefined;
  } catch {
    return undefined;
  }
}

function resolveFetch(opt: typeof fetch | null | undefined): typeof fetch | null {
  if (opt === null) return null;
  if (typeof opt === 'function') return opt;
  return typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null;
}

export function createTraceClient(opts: TraceClientOptions): TraceClient {
  const ringKey = typeof opts.ringKey === 'string' ? opts.ringKey : '';
  const active = opts.sharedMode === true && ringKey.length > 0 && ringKey.length <= 256;
  const fetchFn = active ? resolveFetch(opts.fetchFn) : null;
  const storage = opts.storage ?? null;
  const now = opts.now ?? Date.now;
  const origin = opts.origin ?? '';
  const base = `${origin}${SHARED_WORLD_ENDPOINT_PREFIX}${encodeURIComponent(ringKey)}/traces`;
  const regions = new Map<string, TraceRegionSnapshot>();
  const inFlight = new Set<string>();
  let hidden = new Set(loadHidden(storage));
  let disposed = false;

  const changed = (): void => {
    if (disposed) return;
    try {
      opts.onChange?.();
    } catch {
      // Isolate UI callback errors.
    }
  };

  // Re-reads storage every time so another tab's outbox is respected.
  let memoryOutbox: TraceOutboxEntry[] = [];
  const entries = (): TraceOutboxEntry[] => (storage ? loadOutbox(storage) : memoryOutbox);
  const putEntries = (next: readonly TraceOutboxEntry[]): void => {
    const capped = next.slice(-TRACE_OUTBOX_MAX);
    if (storage) writeJson(storage, TRACE_OUTBOX_KEY, capped);
    else memoryOutbox = capped;
  };
  const updateEntry = (
    traceId: string,
    state: TracePublishState,
    attempts: number,
    code?: string,
  ): void => {
    putEntries(
      entries().map((e) =>
        e.traceId === traceId
          ? {
              traceId: e.traceId,
              ringKey: e.ringKey,
              body: e.body,
              queuedAt: e.queuedAt,
              state,
              attempts,
              ...(code ? { code } : {}),
            }
          : e,
      ),
    );
  };

  const cacheTrace = (trace: TraceRecord): void => {
    const key = `${trace.rs}:${trace.ru}`;
    const snap = regions.get(key);
    if (!snap) return;
    const traces = snap.traces.filter((t) => t.traceId !== trace.traceId);
    regions.set(key, { ...snap, traces: [...traces, trace] });
  };
  const uncacheTrace = (traceId: string): void => {
    for (const [key, snap] of regions) {
      if (snap.traces.some((t) => t.traceId === traceId)) {
        regions.set(key, { ...snap, traces: snap.traces.filter((t) => t.traceId !== traceId) });
      }
    }
  };

  const send = async (entry: TraceOutboxEntry): Promise<TracePublishResult> => {
    if (!fetchFn) return { state: 'pending', code: 'offline' };
    if (inFlight.has(entry.traceId)) return { state: 'pending', code: 'in_flight' };
    inFlight.add(entry.traceId);
    const attempts = entry.attempts + 1;
    try {
      let res: Response;
      try {
        res = await fetchFn(base, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(entry.body),
          signal: timeoutSignal(),
        });
      } catch {
        updateEntry(entry.traceId, 'pending', attempts, 'offline');
        return { state: 'pending', code: 'offline' };
      }
      const body = await readBody(res);
      if (res.ok && body && own(body, 'ok') === true) {
        const trace = sanitizeTraceRecord(own(body, 'trace'), ringKey, now());
        if (trace && trace.traceId === entry.traceId) {
          updateEntry(entry.traceId, 'saved', attempts);
          cacheTrace(trace);
          return { state: 'saved', trace, duplicate: own(body, 'duplicate') === true };
        }
        updateEntry(entry.traceId, 'pending', attempts, 'bad_response');
        return { state: 'pending', code: 'bad_response' };
      }
      const code = errorCode(body, res.status);
      if (res.status === 429 || res.status >= 500 || res.ok) {
        updateEntry(entry.traceId, 'pending', attempts, code);
        return { state: 'pending', code };
      }
      updateEntry(entry.traceId, 'failed', attempts, code);
      return { state: 'failed', code };
    } finally {
      inFlight.delete(entry.traceId);
      changed();
    }
  };

  const hide = (traceId: string): void => {
    if (!isValidTraceId(traceId)) return;
    hidden.delete(traceId);
    hidden.add(traceId);
    hidden = new Set([...hidden].slice(-MAX_HIDDEN));
    writeJson(storage, TRACE_HIDDEN_KEY, [...hidden]);
    changed();
  };

  return {
    ringKey,
    active,
    async publish(draft, traceIdIn) {
      if (!active || disposed) return { state: 'failed', code: 'not_shared' };
      if (draft.ringKey !== ringKey) return { state: 'failed', code: 'wrong_ring' };
      if (checkTraceBounds(draft).length > 0) return { state: 'failed', code: 'invalid_input' };
      const traceId = traceIdIn ?? newTraceId();
      if (!isValidTraceId(traceId)) return { state: 'failed', code: 'invalid_input' };
      let list = entries();
      let entry = list.find((e) => e.traceId === traceId);
      if (!entry) {
        while (list.length >= TRACE_OUTBOX_MAX) {
          const idx = list.findIndex((e) => e.state !== 'pending');
          if (idx < 0) return { state: 'failed', code: 'outbox_full' };
          list = list.filter((_, i) => i !== idx);
        }
        entry = {
          traceId,
          ringKey,
          body: toPublishBody(draft, traceId),
          state: 'pending',
          attempts: 0,
          queuedAt: now(),
        };
        putEntries([...list, entry]);
        changed();
      }
      return send(entry);
    },
    async retryPending() {
      if (!active || disposed) return 0;
      let saved = 0;
      for (const e of entries()) {
        if (disposed) break;
        if (e.ringKey !== ringKey || e.state !== 'pending') continue;
        const result = await send(e);
        if (result.state === 'saved') saved++;
      }
      return saved;
    },
    outbox: () => entries().filter((e) => e.ringKey === ringKey),
    clearOutboxEntry(traceId) {
      const list = entries();
      const next = list.filter((e) => !(e.traceId === traceId && e.state !== 'pending'));
      if (next.length !== list.length) {
        putEntries(next);
        changed();
      }
    },
    async listRegion(coord) {
      if (!fetchFn || disposed) return null;
      const { rs, ru } = coord;
      try {
        const res = await fetchFn(`${base}/${rs}/${ru}`, {
          method: 'GET',
          credentials: 'same-origin',
          signal: timeoutSignal(),
        });
        if (!res.ok || disposed) return null;
        const snap = sanitizeRegionSnapshot(await readBody(res), { ringKey, rs, ru }, now());
        if (!snap) return null;
        const key = `${rs}:${ru}`;
        regions.delete(key);
        regions.set(key, snap);
        while (regions.size > MAX_CACHED_REGIONS) {
          const oldest = regions.keys().next().value;
          if (oldest === undefined) break;
          regions.delete(oldest);
        }
        changed();
        return { ...snap, traces: snap.traces.filter((t) => !hidden.has(t.traceId)) };
      } catch {
        return null;
      }
    },
    cachedTraces() {
      const t = now();
      const out = new Map<string, TraceRecord>();
      for (const snap of regions.values()) {
        for (const trace of snap.traces) {
          if (!hidden.has(trace.traceId) && trace.expiresAt > t) out.set(trace.traceId, trace);
        }
      }
      return [...out.values()];
    },
    async remove(traceId) {
      if (!fetchFn || disposed || !isValidTraceId(traceId))
        return { ok: false, code: 'not_shared' };
      try {
        const res = await fetchFn(`${base}/${encodeURIComponent(traceId)}`, {
          method: 'DELETE',
          credentials: 'same-origin',
          signal: timeoutSignal(),
        });
        const body = await readBody(res);
        if ((res.ok && body && own(body, 'ok') === true) || res.status === 404) {
          uncacheTrace(traceId);
          putEntries(entries().filter((e) => e.traceId !== traceId));
          changed();
          return res.ok ? { ok: true } : { ok: true, code: 'not_found' };
        }
        return { ok: false, code: errorCode(body, res.status) };
      } catch {
        return { ok: false, code: 'offline' };
      }
    },
    async report(traceId, reason) {
      if (!fetchFn || disposed || !isValidTraceId(traceId))
        return { ok: false, code: 'not_shared' };
      if (!TRACE_REPORT_REASONS.includes(reason)) return { ok: false, code: 'invalid_input' };
      try {
        const res = await fetchFn(`${base}/${encodeURIComponent(traceId)}/report`, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ reason }),
          signal: timeoutSignal(),
        });
        const body = await readBody(res);
        if (!res.ok || !body || own(body, 'ok') !== true) {
          return { ok: false, code: errorCode(body, res.status) };
        }
        hide(traceId);
        return { ok: true };
      } catch {
        return { ok: false, code: 'offline' };
      }
    },
    hide,
    dispose() {
      disposed = true;
      regions.clear();
    },
  };
}

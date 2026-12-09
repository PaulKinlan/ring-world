// The main-thread hub (plan section 10): gathers records from every thread's obs port and
// from the main thread itself, watches the page, and hands everything to the sinks.
import { isMessage, type ObsContext, type ObsRecord } from '@arcward/core';
import { safeJson, utf8Length } from './batch.ts';
import {
  observeMemory,
  observePageErrors,
  observePerformance,
  observeReports,
} from './browser-sources.ts';
import { telemetryEnabled } from './consent.ts';
import { attachLocal, currentThread, flushAll, nowEpoch, obs } from './recorder.ts';
import { scrubContextAddress } from './scrub.ts';
import type { Sink } from './sink.ts';
import { consoleSink } from './sinks/console.ts';
import { type NetworkSinkOptions, networkSink } from './sinks/network.ts';
import { userTimingSink } from './sinks/user-timing.ts';

export interface HubOptions {
  /** The collector route, normally OBS_ENDPOINT. */
  endpoint: string;
  ctx: ObsContext;
  /** One obs port per worker. More can be added with `addPort`. */
  ports: MessagePort[];
  /** How often batches go to the network, ms. Plan: 10000. */
  flushMs: number;
  /** Development build: console (everything) and User Timing sinks. Default false. */
  dev?: boolean;
  /**
   * Permits attaching sanitized base64url crash-replay traces (`<= 3,584 B`) to error records
   * when a provider is registered via `hub.setCrashReplayProvider`. Defaults to `true` in dev
   * and `*.workers.dev` previews, and `false` in production (`docs/questions/2026-12-08-crash-replay-telemetry.md`).
   */
  allowCrashReplayUpload?: boolean;
  /** Override the telemetry switch (default: `telemetryEnabled()`). Off keeps only console output. */
  telemetry?: boolean;
  /** Watch the page (reports, performance, errors, memory). Default true. */
  observePage?: boolean;
  /** For tests. */
  network?: Partial<NetworkSinkOptions>;
}

export interface Hub {
  /** Whether records may leave the browser. */
  readonly telemetry: boolean;
  readonly ctx: ObsContext;
  /** Address changes as you walk. Records made before the change keep the old context. */
  setContext(partial: Partial<ObsContext>): void;
  addSink(sink: Sink): void;
  removeSink(sink: Sink): void;
  addPort(port: MessagePort): void;
  /**
   * Registers (or clears with `null`) a synchronous provider of the latest encoded base64url
   * crash replay (`?flags=crash-replay`). Ignored when `allowCrashReplayUpload` is false (prod).
   */
  setCrashReplayProvider(provider: (() => string | undefined) | null): void;
  /** Sends what is buffered. `final` uses sendBeacon, for page hide. */
  flush(final?: boolean): void;
  stop(): void;
}

/** Contexts remembered for records that arrive late from workers. */
const CONTEXT_HISTORY = 256;
/** Maximum crash replay string length accepted for collector `MAX_DATA = 4096` headroom (#181). */
const MAX_CRASH_REPLAY_CHARS = 3584;
const COLLECTOR_MAX_DATA_BYTES = 4096;
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;

function sanitizeCrashReplay(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  if (raw.length === 0 || raw.length > MAX_CRASH_REPLAY_CHARS) return undefined;
  if (!BASE64URL_RE.test(raw)) return undefined;
  return raw;
}

function isPreviewHostname(): boolean {
  const host = globalThis.location?.hostname;
  if (typeof host !== 'string' || host.length === 0) return false;
  return host === 'localhost' || host === '127.0.0.1' || host.endsWith('.workers.dev');
}

function stripReplayField(r: ObsRecord): ObsRecord {
  if (!r || (r.k !== 'error' && r.k !== 'event') || !r.d || !('replay' in r.d)) return r;
  const { replay: _removed, ...rest } = r.d;
  return Object.keys(rest).length > 0 ? { ...r, d: rest } : { ...r, d: undefined };
}

function recordTime(r: ObsRecord): number {
  return r.k === 'span' ? r.t0 : r.t;
}

/**
 * Context addresses carry the exact shareable world link (decision
 * `2026-12-08-obs-record-semantics`, point 5); only emails and non-address query secrets
 * are removed.
 */
function safeContext(ctx: ObsContext | null | undefined): ObsContext {
  const base = ctx && typeof ctx === 'object' ? ctx : ({} as ObsContext);
  return { ...base, address: scrubContextAddress(base.address) };
}

export function startHub(opts: HubOptions): Hub {
  if (currentThread() !== 'main') throw new Error('startHub runs on the main thread only');
  const safeOpts = opts && typeof opts === 'object' ? opts : ({} as HubOptions);
  const telemetry = safeOpts.telemetry ?? telemetryEnabled();
  const dev = safeOpts.dev ?? false;
  const allowCrashReplay = safeOpts.allowCrashReplayUpload ?? (dev || isPreviewHostname());
  let crashReplayProvider: (() => string | undefined) | null = null;
  let ctx = safeContext(safeOpts.ctx);
  const sinks: Sink[] = [consoleSink(dev ? 'all' : 'errors')];
  if (dev) sinks.push(userTimingSink());
  if (telemetry) sinks.push(networkSink({ endpoint: safeOpts.endpoint, ...safeOpts.network }));
  const ports: MessagePort[] = [];
  const stops: Array<() => void> = [];
  /**
   * Recent contexts with the time each took effect, oldest first. Workers flush once a
   * second, so their records can arrive after a change; each record gets the context
   * that was current when it was made.
   */
  const history: Array<{ from: number; ctx: ObsContext }> = [{ from: 0, ctx }];

  function ctxAt(t: number): ObsContext {
    if (!Number.isFinite(t)) return ctx;
    for (let i = history.length - 1; i > 0; i--) {
      const h = history[i];
      if (h && t >= h.from) return h.ctx;
    }
    return history[0]?.ctx ?? ctx;
  }

  function write(records: ObsRecord[], c: ObsContext): void {
    for (const s of [...sinks]) {
      try {
        s.write(records, c);
      } catch (e) {
        // A broken sink must not take the others down, nor loop through obs.
        console.error(`[obs] sink ${s.name} failed`, e);
      }
    }
  }

  function prepareRecords(records: ObsRecord[]): ObsRecord[] {
    if (!Array.isArray(records)) return [];
    if (!allowCrashReplay) {
      let stripped: ObsRecord[] | null = null;
      for (let i = 0; i < records.length; i++) {
        const r = records[i];
        if (!r) continue;
        const clean = stripReplayField(r);
        if (clean !== r) {
          stripped ??= records.slice();
          stripped[i] = clean;
        }
      }
      return stripped ?? records;
    }
    if (!telemetry || !crashReplayProvider) return records;
    let out: ObsRecord[] | null = null;
    let cachedReplay: string | undefined;
    let queried = false;
    for (let i = 0; i < records.length; i++) {
      const r = records[i];
      if (r?.k !== 'error') continue;
      if (r.d && 'replay' in r.d) continue;
      if (!queried) {
        queried = true;
        try {
          cachedReplay = sanitizeCrashReplay(crashReplayProvider());
        } catch {
          cachedReplay = undefined;
        }
      }
      if (!cachedReplay) break;
      const nextData = { ...(r.d ?? {}), replay: cachedReplay };
      const encoded = safeJson(nextData);
      if (encoded === undefined || utf8Length(encoded) > COLLECTOR_MAX_DATA_BYTES) continue;
      out ??= records.slice();
      out[i] = { ...r, d: nextData };
    }
    return out ?? records;
  }

  function receive(incoming: ObsRecord[]): void {
    if (closed || !Array.isArray(incoming) || incoming.length === 0) return;
    const cleaned = incoming.filter((r): r is ObsRecord => r != null && typeof r === 'object');
    if (cleaned.length === 0) return;
    const records = prepareRecords(cleaned);
    const latest = history[history.length - 1]?.from ?? 0;
    if (records.every((r) => !Number.isFinite(recordTime(r)) || recordTime(r) >= latest)) {
      write(records, ctx);
      return;
    }
    // Split into runs that share a context, keeping order.
    let run: ObsRecord[] = [];
    let runCtx: ObsContext | undefined;
    for (const r of records) {
      const c = ctxAt(recordTime(r));
      if (runCtx && c !== runCtx) {
        write(run, runCtx);
        run = [];
      }
      runCtx = c;
      run.push(r);
    }
    if (runCtx && run.length > 0) write(run, runCtx);
  }

  function addPort(port: MessagePort): void {
    if (stopped || !port || typeof port !== 'object') return;
    port.onmessage = (ev: MessageEvent) => {
      if (stopped) return;
      const m = ev?.data;
      if (isMessage(m) && m.type === 'obs') receive(m.records);
    };
    ports.push(port);
  }

  function flushNow(final = false): void {
    flushAll();
    for (const s of [...sinks]) {
      try {
        s.flush?.(final);
      } catch (e) {
        console.error(`[obs] sink ${s.name} flush failed`, e);
      }
    }
  }

  function flush(final = false): void {
    if (stopped) return;
    flushNow(final);
  }

  let stopped = false;
  let closed = false;

  attachLocal(receive);
  if (Array.isArray(safeOpts.ports)) {
    for (const p of safeOpts.ports) addPort(p);
  }

  if (safeOpts.observePage ?? true) {
    stops.push(observePageErrors(), observeReports(), observePerformance(), observeMemory());
    const onHide = () => flush(true);
    const onVisibility = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') flush(true);
    };
    if (typeof addEventListener === 'function') addEventListener('pagehide', onHide);
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', onVisibility);
    }
    stops.push(() => {
      try {
        if (typeof removeEventListener === 'function') removeEventListener('pagehide', onHide);
      } catch {
        // Ignore teardown listener removal errors.
      }
      try {
        if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
          document.removeEventListener('visibilitychange', onVisibility);
        }
      } catch {
        // Ignore teardown listener removal errors.
      }
    });
  }

  const safeFlushMs =
    Number.isFinite(safeOpts.flushMs) && safeOpts.flushMs > 0
      ? Math.min(safeOpts.flushMs, 2_147_483_647)
      : 10_000;
  const timer = setInterval(() => flushNow(false), safeFlushMs);
  (timer as { unref?: () => void }).unref?.();
  stops.push(() => clearInterval(timer));
  obs.event('obs.start', { telemetry, dev });

  return {
    telemetry,
    get ctx() {
      return ctx;
    },
    setContext(partial) {
      if (stopped || !partial || typeof partial !== 'object') return;
      flushAll();
      ctx = safeContext({ ...ctx, ...partial });
      history.push({ from: nowEpoch(), ctx });
      if (history.length > CONTEXT_HISTORY) history.shift();
    },
    addSink(sink) {
      if (stopped || !sink || typeof sink !== 'object') return;
      sinks.push(sink);
    },
    removeSink(sink) {
      const i = sinks.indexOf(sink);
      if (i >= 0) sinks.splice(i, 1);
    },
    addPort,
    setCrashReplayProvider(provider) {
      if (stopped) return;
      crashReplayProvider = allowCrashReplay && typeof provider === 'function' ? provider : null;
    },
    flush,
    stop() {
      if (stopped) return;
      stopped = true;
      crashReplayProvider = null;
      for (const p of ports) {
        try {
          p.onmessage = null;
        } catch {
          // Ignore neutered/closed port errors during teardown.
        }
      }
      ports.length = 0;
      for (const s of stops) {
        try {
          s();
        } catch (e) {
          console.error('[obs] stop hook failed', e);
        }
      }
      flushNow(true);
      attachLocal(undefined);
      closed = true;
      for (const s of [...sinks]) {
        try {
          s.close?.();
        } catch (e) {
          console.error(`[obs] sink ${s.name} close failed`, e);
        }
      }
    },
  };
}

// The main-thread hub (plan section 10): gathers records from every thread's obs port and
// from the main thread itself, watches the page, and hands everything to the sinks.
import { isMessage, type ObsContext, type ObsRecord } from '@arcward/core';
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
  /** Sends what is buffered. `final` uses sendBeacon, for page hide. */
  flush(final?: boolean): void;
  stop(): void;
}

/** Contexts remembered for records that arrive late from workers. */
const CONTEXT_HISTORY = 256;

function recordTime(r: ObsRecord): number {
  return r.k === 'span' ? r.t0 : r.t;
}

/**
 * Context addresses carry the exact shareable world link (decision
 * `2026-12-08-obs-record-semantics`, point 5); only emails and non-address query secrets
 * are removed.
 */
function safeContext(ctx: ObsContext): ObsContext {
  return { ...ctx, address: scrubContextAddress(ctx.address) };
}

export function startHub(opts: HubOptions): Hub {
  if (currentThread() !== 'main') throw new Error('startHub runs on the main thread only');
  const telemetry = opts.telemetry ?? telemetryEnabled();
  const dev = opts.dev ?? false;
  let ctx = safeContext(opts.ctx);
  const sinks: Sink[] = [consoleSink(dev ? 'all' : 'errors')];
  if (dev) sinks.push(userTimingSink());
  if (telemetry) sinks.push(networkSink({ endpoint: opts.endpoint, ...opts.network }));
  const ports: MessagePort[] = [];
  const stops: Array<() => void> = [];
  /**
   * Recent contexts with the time each took effect, oldest first. Workers flush once a
   * second, so their records can arrive after a change; each record gets the context
   * that was current when it was made.
   */
  const history: Array<{ from: number; ctx: ObsContext }> = [{ from: 0, ctx }];

  function ctxAt(t: number): ObsContext {
    for (let i = history.length - 1; i > 0; i--) {
      const h = history[i];
      if (h && t >= h.from) return h.ctx;
    }
    return history[0]?.ctx ?? ctx;
  }

  function write(records: ObsRecord[], c: ObsContext): void {
    for (const s of sinks) {
      try {
        s.write(records, c);
      } catch (e) {
        // A broken sink must not take the others down, nor loop through obs.
        console.error(`[obs] sink ${s.name} failed`, e);
      }
    }
  }

  function receive(records: ObsRecord[]): void {
    const latest = history[history.length - 1]?.from ?? 0;
    if (records.every((r) => recordTime(r) >= latest)) {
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
    port.onmessage = (ev: MessageEvent) => {
      const m = ev.data;
      if (isMessage(m) && m.type === 'obs') receive(m.records);
    };
    ports.push(port);
  }

  function flush(final = false): void {
    flushAll();
    for (const s of sinks) {
      try {
        s.flush?.(final);
      } catch (e) {
        console.error(`[obs] sink ${s.name} flush failed`, e);
      }
    }
  }

  attachLocal(receive);
  for (const p of opts.ports) addPort(p);

  if (opts.observePage ?? true) {
    stops.push(observePageErrors(), observeReports(), observePerformance(), observeMemory());
    const onHide = () => flush(true);
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flush(true);
    };
    addEventListener('pagehide', onHide);
    document.addEventListener('visibilitychange', onVisibility);
    stops.push(() => {
      removeEventListener('pagehide', onHide);
      document.removeEventListener('visibilitychange', onVisibility);
    });
  }

  const safeFlushMs =
    Number.isFinite(opts.flushMs) && opts.flushMs > 0
      ? Math.min(opts.flushMs, 2_147_483_647)
      : 10_000;
  const timer = setInterval(() => flush(false), safeFlushMs);
  stops.push(() => clearInterval(timer));
  obs.event('obs.start', { telemetry, dev });
  let stopped = false;

  return {
    telemetry,
    get ctx() {
      return ctx;
    },
    setContext(partial) {
      flushAll();
      ctx = safeContext({ ...ctx, ...partial });
      history.push({ from: nowEpoch(), ctx });
      if (history.length > CONTEXT_HISTORY) history.shift();
    },
    addSink(sink) {
      sinks.push(sink);
    },
    removeSink(sink) {
      const i = sinks.indexOf(sink);
      if (i >= 0) sinks.splice(i, 1);
    },
    addPort,
    flush,
    stop() {
      if (stopped) return;
      stopped = true;
      for (const s of stops) s();
      flush(true);
      for (const s of sinks) s.close?.();
      for (const p of ports) p.onmessage = null;
      attachLocal(undefined);
    },
  };
}

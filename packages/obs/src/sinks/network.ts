// Sends ObsBatch JSON to the collector: fetch(keepalive) on the timer, sendBeacon on
// page hide (plan section 10). Records are grouped by the context they were made under,
// so a batch never carries an address from after its records.
import { OBS_MAX_BATCH_BYTES, type ObsContext, type ObsRecord } from '@arcward/core';
import { splitBatches, utf8Length } from '../batch.ts';
import type { Sink } from '../sink.ts';

/** Records held while the network is slow; beyond this the oldest non-errors go. */
export const NETWORK_BUFFER_MAX = 20000;
/** After an error, send within this many ms rather than waiting for the timer. */
const ERROR_FLUSH_MS = 1000;

export interface NetworkSinkOptions {
  endpoint: string;
  fetch?: typeof fetch;
  beacon?: (url: string, body: string) => boolean;
  maxBytes?: number;
}

interface Group {
  ctx: ObsContext;
  records: ObsRecord[];
}

export interface NetworkSink extends Sink {
  /** Bodies that failed or records dropped so far; reported as `obs.net.*` counts. */
  readonly stats: { sent: number; failed: number; dropped: number };
  /** Resolves when every request sent so far has finished. For tests and shutdown. */
  idle(): Promise<void>;
}

function defaultBeacon(url: string, body: string): boolean {
  return navigator.sendBeacon(url, new Blob([body], { type: 'application/json' }));
}

export function networkSink(opts: NetworkSinkOptions): NetworkSink {
  const doFetch = opts.fetch ?? globalThis.fetch.bind(globalThis);
  const beacon = opts.beacon ?? defaultBeacon;
  let groups: Group[] = [];
  let held = 0;
  let errorTimer: ReturnType<typeof setTimeout> | undefined;
  const stats = { sent: 0, failed: 0, dropped: 0 };

  function trim(): void {
    for (const g of groups) {
      if (held <= NETWORK_BUFFER_MAX) return;
      const before = g.records.length;
      g.records = g.records.filter((r) => r.k === 'error');
      const removed = before - g.records.length;
      held -= removed;
      stats.dropped += removed;
    }
  }

  /** Requests go one at a time: the 64 KB keepalive quota is shared by all in flight. */
  let chain: Promise<void> = Promise.resolve();

  function post(body: string): Promise<void> {
    return doFetch(opts.endpoint, {
      method: 'POST',
      body,
      keepalive: true,
      headers: { 'content-type': 'application/json' },
    }).then(
      (res) => {
        if (res.ok) stats.sent++;
        else stats.failed++;
      },
      () => {
        stats.failed++;
      },
    );
  }

  function take(): Group[] {
    if (errorTimer !== undefined) clearTimeout(errorTimer);
    errorTimer = undefined;
    const out = groups;
    groups = [];
    held = 0;
    return out;
  }

  function bodiesOf(gs: Group[]): string[] {
    const bodies: string[] = [];
    for (const g of gs) {
      if (g.records.length === 0) continue;
      try {
        const r = splitBatches(g.ctx, g.records, opts.maxBytes);
        stats.dropped += r.dropped;
        bodies.push(...r.bodies);
      } catch {
        // One bad group must not lose the others.
        stats.dropped += g.records.length;
      }
    }
    return bodies;
  }

  function send(final: boolean): void {
    const gs = take();
    if (!final) {
      for (const body of bodiesOf(gs)) chain = chain.then(() => post(body));
      return;
    }
    // Page hide: there is no later. Beacons share one quota of about 64 KB, so errors
    // go first, then the rest while it fits; what does not fit is counted as dropped.
    const errorsFirst = gs.map((g) => ({
      ctx: g.ctx,
      records: g.records.filter((r) => r.k === 'error'),
    }));
    const others = gs.map((g) => ({
      ctx: g.ctx,
      records: g.records.filter((r) => r.k !== 'error'),
    }));
    let budget = opts.maxBytes ?? OBS_MAX_BATCH_BYTES;
    for (const body of [...bodiesOf(errorsFirst), ...bodiesOf(others)]) {
      const len = utf8Length(body);
      if (len > budget || !beacon(opts.endpoint, body)) {
        stats.failed++;
        continue;
      }
      budget -= len;
      stats.sent++;
    }
  }

  return {
    name: 'network',
    stats,
    idle: () => chain,
    write(records, ctx) {
      let g = groups[groups.length - 1];
      if (!g || g.ctx !== ctx) {
        g = { ctx, records: [] };
        groups.push(g);
      }
      let hasError = false;
      for (const r of records) {
        g.records.push(r);
        if (r.k === 'error') hasError = true;
      }
      held += records.length;
      if (held > NETWORK_BUFFER_MAX) trim();
      if (hasError && errorTimer === undefined) {
        errorTimer = setTimeout(() => send(false), ERROR_FLUSH_MS);
      }
    },
    flush(final) {
      send(final);
    },
    close() {
      send(true);
    },
  };
}

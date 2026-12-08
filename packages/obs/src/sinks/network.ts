// Sends ObsBatch JSON to the collector: fetch(keepalive) on the timer, sendBeacon on
// page hide (plan section 10). Records are grouped by the context they were made under,
// so a batch never carries an address from after its records.
import type { ObsContext, ObsRecord } from '@arcward/core';
import { splitBatches } from '../batch.ts';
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

  function send(final: boolean): void {
    if (errorTimer !== undefined) clearTimeout(errorTimer);
    errorTimer = undefined;
    const out = groups;
    groups = [];
    held = 0;
    for (const g of out) {
      if (g.records.length === 0) continue;
      const { bodies, dropped } = splitBatches(g.ctx, g.records, opts.maxBytes);
      stats.dropped += dropped;
      for (const body of bodies) {
        if (final) {
          if (beacon(opts.endpoint, body)) stats.sent++;
          else stats.failed++;
        } else {
          doFetch(opts.endpoint, {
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
      }
    }
  }

  return {
    name: 'network',
    stats,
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

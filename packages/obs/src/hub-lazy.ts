// Lazy-loaded browser observers, error breadcrumbs, network batching sink, and dev sinks
// hydrated asynchronously after startHub() so boot-shell excludes non-tick-0 telemetry.
import type { ObsContext, ObsRecord } from '@arcward/core';
import { attachBreadcrumbsToErrorData, BreadcrumbRing } from './runtime/breadcrumbs.ts';
import {
  type BufferedPageErrorEvent,
  observeMemory,
  observePageErrors,
  observePerformance,
  observeReports,
} from './runtime/browser-observers.ts';
import { consoleSink } from './runtime/console.ts';
import { type NetworkSinkOptions, networkSink } from './runtime/network.ts';
import { userTimingSink } from './runtime/user-timing.ts';
import type { Sink } from './sink.ts';

export interface BufferedBatch {
  readonly ctx: ObsContext;
  readonly records: ObsRecord[];
}

export interface LazyRuntimeArgs {
  readonly endpoint: string;
  readonly network?: Partial<NetworkSinkOptions>;
  readonly telemetry: boolean;
  readonly dev: boolean;
  readonly observePage: boolean;
  readonly flushMs: number;
  readonly sinks: Sink[];
  readonly errorConsoleSink: Sink;
  readonly stops: Array<() => void>;
  readonly onFlush: (final: boolean) => void;
  readonly earlyEvents: Array<Extract<ObsRecord, { k: 'event' }>>;
  readonly pendingNet: BufferedBatch[];
  readonly pendingDev: ObsRecord[];
  readonly detachEarlyPageErrors: () => BufferedPageErrorEvent[];
}

export interface HubLazyRuntime {
  pushBreadcrumb(record: Extract<ObsRecord, { k: 'event' }>): void;
  attachBreadcrumbs(
    data: Record<string, unknown> | undefined,
    maxBytes: number,
  ): Record<string, unknown> | undefined;
  clear(): void;
}

export function hydrateHubRuntime(args: LazyRuntimeArgs): HubLazyRuntime {
  const breadcrumbs = new BreadcrumbRing();
  for (const ev of args.earlyEvents) {
    breadcrumbs.push(ev);
  }
  args.earlyEvents.length = 0;

  if (args.telemetry) {
    const netSink = networkSink({ endpoint: args.endpoint, ...args.network });
    args.sinks.push(netSink);
    for (const batch of args.pendingNet) {
      netSink.write(batch.records, batch.ctx);
    }
    args.pendingNet.length = 0;
  }

  if (args.dev) {
    const devConsole = consoleSink('all');
    const idx = args.sinks.indexOf(args.errorConsoleSink);
    if (idx >= 0) args.sinks[idx] = devConsole;
    else args.sinks.unshift(devConsole);
    const ut = userTimingSink();
    args.sinks.push(ut);
    if (args.pendingDev.length > 0) {
      const nonErrors = args.pendingDev.filter((r) => r.k !== 'error');
      const fallbackCtx = {} as ObsContext;
      if (nonErrors.length > 0) {
        try {
          devConsole.write(nonErrors, fallbackCtx);
        } catch (e) {
          console.error('[obs] sink console failed', e);
        }
      }
      try {
        ut.write(args.pendingDev, fallbackCtx);
      } catch (e) {
        console.error('[obs] sink user-timing failed', e);
      }
      args.pendingDev.length = 0;
    }
  }

  const bufferedErrors = args.detachEarlyPageErrors();
  if (args.observePage) {
    args.stops.push(
      observePageErrors(globalThis, bufferedErrors),
      observeReports(),
      observePerformance(),
      observeMemory(),
    );
  }

  const safeFlushMs =
    Number.isFinite(args.flushMs) && args.flushMs > 0
      ? Math.min(args.flushMs, 2_147_483_647)
      : 10_000;
  const timer = setInterval(() => args.onFlush(false), safeFlushMs);
  (timer as { unref?: () => void }).unref?.();
  args.stops.push(() => clearInterval(timer));

  return {
    pushBreadcrumb(record) {
      breadcrumbs.push(record);
    },
    attachBreadcrumbs(data, maxBytes) {
      return attachBreadcrumbsToErrorData(data, breadcrumbs, maxBytes);
    },
    clear() {
      breadcrumbs.clear();
    },
  };
}

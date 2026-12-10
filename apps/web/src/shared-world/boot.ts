// App-level lifecycle controller for `?flags=shared-world-sync`:
// binds `SharedWorldSyncClient` to `app.readLiveView`/`readCurrentView` + `app.onRingChange`
// and enforces strict zero-network silence on `/r/` untouched worlds unless explicitly opted in.
import type { RingPos, RingSpec } from '@arcward/core';
import { ringKey } from '@arcward/ringspec';
import type { App, AppRingUpdate } from '../app.ts';
import {
  createSharedWorldSyncClient,
  type SharedWorldSyncClient,
  type SharedWorldSyncClientOptions,
} from './client.ts';
import {
  isSharedWorldPathname,
  type SharedWorldHabitatMetadata,
  type SharedWorldRegionCoord,
  type SharedWorldSyncStatus,
  type SharedWorldSyncTelemetry,
} from './types.ts';

/** CustomEvent dispatched on `document` whenever shared-world sync status updates. */
export const SHARED_WORLD_SYNC_EVENT = 'arcward:shared-world-sync';

export interface AttachSharedWorldSyncOptions
  extends Omit<SharedWorldSyncClientOptions, 'ringKey' | 'circumferenceM' | 'sharedMode'> {
  /** Override pathname detection (tests). Default `location.pathname`. */
  readonly pathname?: string;
  /** Override `Document` for status event dispatch. Default `globalThis.document`. */
  readonly eventDoc?: Pick<Document, 'dispatchEvent'> | null;
}

export interface SharedWorldSyncController {
  readonly client: SharedWorldSyncClient;
  status(): SharedWorldSyncStatus;
  habitat(): SharedWorldHabitatMetadata;
  telemetry(): SharedWorldSyncTelemetry;
  refreshPosition(): SharedWorldRegionCoord | null;
  setHideAgents(hide: boolean): void;
  syncNow(): Promise<{ sent: number; applied: number }>;
  stop(): void;
}

function safeCall(fn: (() => void) | null | undefined): void {
  if (typeof fn !== 'function') return;
  try {
    fn();
  } catch {
    // Isolate teardown throws.
  }
}

function safeRingKey(spec: RingSpec | null | undefined): string {
  if (!spec) return '';
  try {
    return ringKey(spec);
  } catch {
    return '';
  }
}

function resolvePathname(explicit: string | undefined): string {
  if (typeof explicit === 'string') return explicit;
  try {
    return globalThis.location?.pathname ?? '/';
  } catch {
    return '/';
  }
}

function readAppPos(
  app: Pick<App, 'readLiveView' | 'readCurrentView'> | null | undefined,
): RingPos | null {
  if (!app) return null;
  if (typeof app.readLiveView === 'function') {
    try {
      const live = app.readLiveView();
      if (live?.pos) return live.pos;
    } catch {
      // Fall back to readCurrentView.
    }
  }
  if (typeof app.readCurrentView === 'function') {
    try {
      const current = app.readCurrentView();
      if (current?.pos) return current.pos;
    } catch {
      // Ignore view read failures.
    }
  }
  return null;
}

export function attachSharedWorldSync(
  app: Pick<App, 'spec' | 'readLiveView' | 'readCurrentView' | 'onRingChange'>,
  opts: AttachSharedWorldSyncOptions = {},
): SharedWorldSyncController {
  const safeOpts: AttachSharedWorldSyncOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const pathname = resolvePathname(safeOpts.pathname);
  const sharedMode = isSharedWorldPathname(pathname);
  const eventDoc =
    safeOpts.eventDoc !== undefined ? safeOpts.eventDoc : (globalThis.document ?? null);

  let stopped = false;
  let unsubRing: (() => void) | undefined;

  const dispatchStatus = (status: SharedWorldSyncStatus): void => {
    if (stopped) return;
    if (safeOpts.onStatusChange) {
      try {
        safeOpts.onStatusChange(status);
      } catch {
        // Isolate user callback throws.
      }
    }
    if (!eventDoc || typeof CustomEvent !== 'function') return;
    try {
      eventDoc.dispatchEvent(new CustomEvent(SHARED_WORLD_SYNC_EVENT, { detail: status }));
    } catch {
      // Ignore synthetic/headless DOM dispatch failures.
    }
  };

  const client = createSharedWorldSyncClient({
    ...safeOpts,
    ringKey: safeRingKey(app?.spec),
    circumferenceM: app?.spec?.circumferenceM ?? 0,
    generator: app?.spec?.generator,
    ends: app?.spec?.ends,
    bands: app?.spec?.bands,
    sharedMode,
    readPos: safeOpts.readPos ?? (() => readAppPos(app)),
    onStatusChange: dispatchStatus,
  });

  const initialPos = readAppPos(app);
  if (initialPos) client.setPosition(initialPos);

  if (app && typeof app.onRingChange === 'function') {
    try {
      unsubRing = app.onRingChange((next: AppRingUpdate) => {
        if (stopped || !next?.spec) return;
        const nextPathname = resolvePathname(safeOpts.pathname);
        client.setRing(
          safeRingKey(next.spec),
          next.spec.circumferenceM,
          isSharedWorldPathname(nextPathname),
          {
            generator: next.spec.generator,
            ends: next.spec.ends,
            bands: next.spec.bands,
          },
        );
        const nextPos = next.spawn ?? readAppPos(app);
        if (nextPos) client.setPosition(nextPos);
      });
    } catch {
      unsubRing = undefined;
    }
  }

  client.start();

  return {
    client,
    status: () => client.status(),
    habitat: () => client.habitat(),
    telemetry: () => client.telemetry(),
    refreshPosition: () => {
      if (stopped) return null;
      return client.setPosition(readAppPos(app));
    },
    setHideAgents: (hide: boolean) => client.setHideAgents(hide),
    syncNow: () => client.syncNow(),
    stop() {
      if (stopped) return;
      stopped = true;
      safeCall(unsubRing);
      unsubRing = undefined;
      safeCall(() => client.stop());
    },
  };
}

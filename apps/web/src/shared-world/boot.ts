// App-level lifecycle controller for `?flags=shared-world-sync`:
// binds `SharedWorldSyncClient` to `app.readLiveView`/`readCurrentView` + `app.onRingChange`,
// wires `createSharedWorldStoreBridge` to real sim op-logs and persistence stores,
// and enforces strict zero-network silence on `/r/` untouched worlds unless explicitly opted in.
import type { RingPos, RingSpec } from '@arcward/core';
import { ringKey } from '@arcward/ringspec';
import { RingCairnLog, RingEchoStoneLog, RingMarkingLog } from '@arcward/sim';
import type { App, AppRingUpdate } from '../app.ts';
import { type CairnStore, createCairnStore } from '../cairns/store.ts';
import { createEchoStoneStore, type EchoStoneStore } from '../echo-stones/store.ts';
import { createWorldMarkingStore, type WorldMarkingStore } from '../world-markings/store.ts';
import {
  createSharedWorldSyncClient,
  type SharedWorldSyncClient,
  type SharedWorldSyncClientOptions,
} from './client.ts';
import {
  applyRemoteOpToCairnLog,
  applyRemoteOpToEchoStoneLog,
  applyRemoteOpToMarkingLog,
  createSharedWorldStoreBridge,
  type SharedWorldOptimisticRollback,
  type SharedWorldStoreBridge,
} from './store-bridge.ts';
import {
  isSharedWorldPathname,
  type SharedWorldAuthorKind,
  type SharedWorldHabitatMetadata,
  type SharedWorldOpRecord,
  type SharedWorldRegionCoord,
  type SharedWorldSyncStatus,
  type SharedWorldSyncTelemetry,
} from './types.ts';

/** CustomEvent dispatched on `document` whenever shared-world sync status updates. */
export const SHARED_WORLD_SYNC_EVENT = 'arcward:shared-world-sync';

/** CustomEvent dispatched on `document` whenever a remote shared-world op is applied locally. */
export const SHARED_WORLD_OP_APPLIED_EVENT = 'arcward:shared-world-op-applied';

const DEFAULT_SHARED_WORLD_AUTHOR_ID = 'guest:local';

export interface SharedWorldDomainLogs {
  readonly cairns: RingCairnLog | null;
  readonly echoStones: RingEchoStoneLog | null;
  readonly markings: RingMarkingLog | null;
}

export interface AttachSharedWorldSyncOptions
  extends Omit<SharedWorldSyncClientOptions, 'ringKey' | 'circumferenceM' | 'sharedMode'> {
  /** Override pathname detection (tests). Default `location.pathname`. */
  readonly pathname?: string;
  /** Override `Document` for status event dispatch. Default `globalThis.document`. */
  readonly eventDoc?: Pick<Document, 'dispatchEvent'> | null;
  /** Local author identity attached to bridged optimistic ops. Default `'guest:local'`. */
  readonly authorId?: string;
  /** Local author kind attached to bridged optimistic ops. Default `'human'`. */
  readonly authorKind?: SharedWorldAuthorKind;
  /** Optional custom cairn log/store wiring (tests or shared host bridge). */
  readonly cairns?: {
    readonly log?: RingCairnLog;
    readonly store?: Pick<CairnStore, 'save'> | CairnStore | null;
  };
  /** Optional custom echo-stone log/store wiring (tests or shared host bridge). */
  readonly echoStones?: {
    readonly log?: RingEchoStoneLog;
    readonly store?: Pick<EchoStoneStore, 'save'> | EchoStoneStore | null;
  };
  /** Optional custom world-marking log/store wiring (tests or shared host bridge). */
  readonly markings?: {
    readonly log?: RingMarkingLog;
    readonly store?: Pick<WorldMarkingStore, 'save'> | WorldMarkingStore | null;
  };
  /** Forwarded whenever `createSharedWorldStoreBridge` applies a remote op cleanly. */
  readonly onApplied?: (op: SharedWorldOpRecord) => void;
  /** Forwarded whenever `createSharedWorldStoreBridge` rolls back an optimistic op. */
  readonly onRollback?: (info: SharedWorldOptimisticRollback) => void;
}

export interface SharedWorldSyncController {
  readonly client: SharedWorldSyncClient;
  readonly bridge?: SharedWorldStoreBridge;
  readonly ready?: Promise<void>;
  logs?(): SharedWorldDomainLogs;
  status(): SharedWorldSyncStatus;
  habitat(): SharedWorldHabitatMetadata;
  telemetry(): SharedWorldSyncTelemetry;
  refreshPosition(): SharedWorldRegionCoord | null;
  setHideAgents(hide: boolean): void;
  syncNow(): Promise<{ sent: number; applied: number }>;
  stop(): void;
}

type SaveFlushDisposeStore<T> = Pick<CairnStore, 'save'> & {
  flush?: () => Promise<void>;
  dispose?: () => void;
  save: (snap: T) => void;
};

function safeCall(fn: (() => void) | null | undefined): void {
  if (typeof fn !== 'function') return;
  try {
    fn();
  } catch {
    // Isolate teardown throws.
  }
}

function safeFlushStore(store: { flush?: () => Promise<void> } | null | undefined): void {
  if (!store || typeof store.flush !== 'function') return;
  try {
    void store.flush().catch(() => {});
  } catch {
    // Ignore store flush throws.
  }
}

function disposeStoreIfOwned(
  store: { flush?: () => Promise<void>; dispose?: () => void } | null | undefined,
  owned: boolean,
): void {
  if (!store) return;
  if (!owned) {
    safeFlushStore(store);
    return;
  }
  if (typeof store.flush === 'function') {
    try {
      void store
        .flush()
        .catch(() => {})
        .finally(() => safeCall(store.dispose));
      return;
    } catch {
      // Fall through to direct dispose.
    }
  }
  safeCall(store.dispose);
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

function resolveAuthorId(explicit: string | undefined): string {
  if (typeof explicit === 'string' && explicit.trim().length > 0) {
    return explicit.trim();
  }
  return DEFAULT_SHARED_WORLD_AUTHOR_ID;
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

function hydrateDomain<TSnap, TLog>(opts: {
  readonly enabled: boolean;
  readonly load: (() => Promise<TSnap | null>) | null;
  readonly getLog: () => TLog | null;
  readonly isStale: () => boolean;
  readonly importSnap: (log: TLog, snap: TSnap) => void;
  readonly buffered: SharedWorldOpRecord[];
  readonly replay: (log: TLog, op: SharedWorldOpRecord) => void;
  readonly onFinish: () => void;
}): Promise<void> {
  if (!opts.enabled || !opts.load) {
    opts.onFinish();
    return Promise.resolve();
  }
  return opts
    .load()
    .then((snap) => {
      if (opts.isStale()) return;
      opts.onFinish();
      const log = opts.getLog();
      if (log && snap != null) {
        opts.importSnap(log, snap);
        for (const op of opts.buffered) {
          opts.replay(log, op);
        }
      }
      opts.buffered.length = 0;
    })
    .catch(() => {
      if (!opts.isStale()) {
        opts.onFinish();
        opts.buffered.length = 0;
      }
    });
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
  const authorId = resolveAuthorId(safeOpts.authorId);
  const authorKind: SharedWorldAuthorKind = safeOpts.authorKind ?? 'human';
  const storeOpts = safeOpts.win === null ? { eventTarget: null } : {};

  const externalCairnLog = safeOpts.cairns?.log;
  const externalEchoLog = safeOpts.echoStones?.log;
  const externalMarkingLog = safeOpts.markings?.log;

  const hasExplicitCairnStore =
    safeOpts.cairns !== undefined && Object.hasOwn(safeOpts.cairns, 'store');
  const hasExplicitEchoStore =
    safeOpts.echoStones !== undefined && Object.hasOwn(safeOpts.echoStones, 'store');
  const hasExplicitMarkingStore =
    safeOpts.markings !== undefined && Object.hasOwn(safeOpts.markings, 'store');

  const ownsCairnStore = !hasExplicitCairnStore;
  const ownsEchoStore = !hasExplicitEchoStore;
  const ownsMarkingStore = !hasExplicitMarkingStore;

  const cairnStore = ownsCairnStore
    ? createCairnStore(storeOpts)
    : ((safeOpts.cairns?.store ?? null) as unknown as SaveFlushDisposeStore<
        ReturnType<RingCairnLog['exportSnapshot']>
      > | null);
  const echoStoneStore = ownsEchoStore
    ? createEchoStoneStore(storeOpts)
    : ((safeOpts.echoStones?.store ?? null) as unknown as SaveFlushDisposeStore<
        ReturnType<RingEchoStoneLog['exportSnapshot']>
      > | null);
  const markingStore = ownsMarkingStore
    ? createWorldMarkingStore(storeOpts)
    : ((safeOpts.markings?.store ?? null) as unknown as SaveFlushDisposeStore<
        ReturnType<RingMarkingLog['exportSnapshot']>
      > | null);

  let stopped = false;
  let loadGen = 0;
  let activeSpec: RingSpec | undefined = app?.spec;
  let activeRingKey = safeRingKey(activeSpec);
  let activeCircumferenceM = activeSpec?.circumferenceM ?? 0;

  let cairnLog: RingCairnLog | null =
    externalCairnLog ?? (activeRingKey ? new RingCairnLog(activeRingKey) : null);
  let echoStoneLog: RingEchoStoneLog | null =
    externalEchoLog ?? (activeRingKey ? new RingEchoStoneLog(activeRingKey) : null);
  let markingLog: RingMarkingLog | null =
    externalMarkingLog ?? (activeRingKey ? new RingMarkingLog(activeRingKey) : null);

  let hydratingCairns = false;
  let hydratingEchoStones = false;
  let hydratingMarkings = false;
  const bufferedCairns: SharedWorldOpRecord[] = [];
  const bufferedEchoStones: SharedWorldOpRecord[] = [];
  const bufferedMarkings: SharedWorldOpRecord[] = [];

  let unsubRing: (() => void) | undefined;
  let bridge: SharedWorldStoreBridge | undefined;

  const dispatchEventSafe = (type: string, detail: unknown): void => {
    if (stopped || !eventDoc || typeof CustomEvent !== 'function') return;
    try {
      eventDoc.dispatchEvent(new CustomEvent(type, { detail }));
    } catch {
      // Ignore synthetic/headless DOM dispatch failures.
    }
  };

  const dispatchStatus = (status: SharedWorldSyncStatus): void => {
    if (stopped) return;
    if (safeOpts.onStatusChange) {
      try {
        safeOpts.onStatusChange(status);
      } catch {
        // Isolate user callback throws.
      }
    }
    dispatchEventSafe(SHARED_WORLD_SYNC_EVENT, status);
  };

  const client = createSharedWorldSyncClient({
    ...safeOpts,
    ringKey: activeRingKey,
    circumferenceM: activeCircumferenceM,
    generator: activeSpec?.generator,
    ends: activeSpec?.ends,
    bands: activeSpec?.bands,
    sharedMode,
    readPos: safeOpts.readPos ?? (() => readAppPos(app)),
    onStatusChange: dispatchStatus,
  });

  const hydrateRingLogs = (spec: RingSpec | undefined): Promise<void> => {
    const gen = ++loadGen;
    bufferedCairns.length = 0;
    bufferedEchoStones.length = 0;
    bufferedMarkings.length = 0;

    if (!spec) {
      hydratingCairns = false;
      hydratingEchoStones = false;
      hydratingMarkings = false;
      return Promise.resolve();
    }

    const rk = safeRingKey(spec);
    const circM = spec.circumferenceM;
    const halfWidthM = Number.isFinite(spec.widthM) ? spec.widthM * 0.5 : undefined;
    const fullCairnStore = cairnStore as Partial<CairnStore> | null;
    const fullEchoStore = echoStoneStore as Partial<EchoStoneStore> | null;
    const fullMarkingStore = markingStore as Partial<WorldMarkingStore> | null;
    const cairnLoad = fullCairnStore?.load;
    const echoLoad = fullEchoStore?.load;
    const markingLoad = fullMarkingStore?.load;

    hydratingCairns = Boolean(
      !externalCairnLog && rk && cairnLog && typeof cairnLoad === 'function',
    );
    hydratingEchoStones = Boolean(
      !externalEchoLog && rk && echoStoneLog && typeof echoLoad === 'function',
    );
    hydratingMarkings = Boolean(
      !externalMarkingLog && rk && markingLog && typeof markingLoad === 'function',
    );

    const isStale = () => stopped || gen !== loadGen;

    return Promise.all([
      hydrateDomain({
        enabled: hydratingCairns,
        load: hydratingCairns && cairnLoad ? () => cairnLoad.call(fullCairnStore, rk, circM) : null,
        getLog: () => cairnLog,
        isStale,
        importSnap: (log, snap) => log.importSnapshot(snap, circM),
        buffered: bufferedCairns,
        replay: (log, op) => void applyRemoteOpToCairnLog(op, log, circM, cairnStore),
        onFinish: () => {
          hydratingCairns = false;
        },
      }),
      hydrateDomain({
        enabled: hydratingEchoStones,
        load:
          hydratingEchoStones && echoLoad ? () => echoLoad.call(fullEchoStore, rk, circM) : null,
        getLog: () => echoStoneLog,
        isStale,
        importSnap: (log, snap) => log.importSnapshot(snap, circM),
        buffered: bufferedEchoStones,
        replay: (log, op) => void applyRemoteOpToEchoStoneLog(op, log, circM, echoStoneStore),
        onFinish: () => {
          hydratingEchoStones = false;
        },
      }),
      hydrateDomain({
        enabled: hydratingMarkings,
        load:
          hydratingMarkings && markingLoad
            ? () => markingLoad.call(fullMarkingStore, rk, circM, halfWidthM)
            : null,
        getLog: () => markingLog,
        isStale,
        importSnap: (log, snap) => log.importSnapshot(snap, circM, halfWidthM),
        buffered: bufferedMarkings,
        replay: (log, op) => void applyRemoteOpToMarkingLog(op, log, circM, markingStore),
        onFinish: () => {
          hydratingMarkings = false;
        },
      }),
    ]).then(() => undefined);
  };

  const mountBridge = (): void => {
    safeCall(() => bridge?.stop());
    bridge = undefined;
    if (stopped || (!cairnLog && !echoStoneLog && !markingLog)) return;

    bridge = createSharedWorldStoreBridge(client, {
      circumferenceM: () => activeCircumferenceM,
      authorId,
      authorKind,
      cairns: cairnLog ? { log: cairnLog, store: cairnStore } : undefined,
      echoStones: echoStoneLog ? { log: echoStoneLog, store: echoStoneStore } : undefined,
      markings: markingLog ? { log: markingLog, store: markingStore } : undefined,
      onApplied(op) {
        if (stopped) return;
        if (hydratingCairns && op.kind === 'cairn') bufferedCairns.push(op);
        else if (hydratingEchoStones && op.kind === 'echo-stone') bufferedEchoStones.push(op);
        else if (hydratingMarkings && op.kind === 'marking') bufferedMarkings.push(op);
        if (safeOpts.onApplied) {
          try {
            safeOpts.onApplied(op);
          } catch {
            // Isolate user callback throws.
          }
        }
        dispatchEventSafe(SHARED_WORLD_OP_APPLIED_EVENT, { ringKey: activeRingKey, op });
      },
      onRollback: safeOpts.onRollback,
    });
  };

  let ready = hydrateRingLogs(activeSpec);
  mountBridge();

  const initialPos = readAppPos(app);
  if (initialPos) client.setPosition(initialPos);

  if (app && typeof app.onRingChange === 'function') {
    try {
      unsubRing = app.onRingChange((next: AppRingUpdate) => {
        if (stopped) return;
        safeCall(() => bridge?.stop());
        bridge = undefined;
        safeFlushStore(cairnStore);
        safeFlushStore(echoStoneStore);
        safeFlushStore(markingStore);

        if (!next?.spec) {
          loadGen++;
          activeSpec = undefined;
          activeRingKey = '';
          activeCircumferenceM = 0;
          if (!externalCairnLog) cairnLog = null;
          if (!externalEchoLog) echoStoneLog = null;
          if (!externalMarkingLog) markingLog = null;
          return;
        }

        const nextPathname = resolvePathname(safeOpts.pathname);
        activeSpec = next.spec;
        activeRingKey = safeRingKey(next.spec);
        activeCircumferenceM = next.spec.circumferenceM;

        if (!externalCairnLog) cairnLog = activeRingKey ? new RingCairnLog(activeRingKey) : null;
        if (!externalEchoLog) {
          echoStoneLog = activeRingKey ? new RingEchoStoneLog(activeRingKey) : null;
        }
        if (!externalMarkingLog) {
          markingLog = activeRingKey ? new RingMarkingLog(activeRingKey) : null;
        }

        ready = hydrateRingLogs(next.spec);
        mountBridge();

        client.setRing(activeRingKey, activeCircumferenceM, isSharedWorldPathname(nextPathname), {
          generator: next.spec.generator,
          ends: next.spec.ends,
          bands: next.spec.bands,
        });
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
    get bridge() {
      return bridge;
    },
    get ready() {
      return ready;
    },
    logs: () => ({
      cairns: cairnLog,
      echoStones: echoStoneLog,
      markings: markingLog,
    }),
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
      loadGen++;
      safeCall(unsubRing);
      unsubRing = undefined;
      safeCall(() => bridge?.stop());
      bridge = undefined;
      safeCall(() => client.stop());
      disposeStoreIfOwned(cairnStore, ownsCairnStore);
      disposeStoreIfOwned(echoStoneStore, ownsEchoStore);
      disposeStoreIfOwned(markingStore, ownsMarkingStore);
    },
  };
}

import type { AtlasSnapshot, MainToSim, RingKey, SimToMain } from '@arcward/core';
import { ringKey } from '@arcward/ringspec';
import type { Channel } from '@arcward/transport';
import type { App } from '../app.ts';
import { type AtlasStore, type AtlasStoreOptions, createAtlasStore } from './store.ts';

/** Narrow sim channel surface needed by `bindAtlasChannel` (decoupled for tests). */
export interface AtlasSimLink {
  onAtlas(listener: (snapshot: AtlasSnapshot) => void): () => void;
  sendLoadAtlas(snapshot: AtlasSnapshot | null): void;
}

export interface AtlasBinding {
  /** Resolves once the stored snapshot (or `null`) has been dispatched as `loadAtlas`. */
  readonly ready: Promise<AtlasSnapshot | null>;
  stop(): void;
}

export interface BindAtlasOptions {
  /** Returns true when `load(ringKey)` rejected an existing corrupt or future-version record. */
  readonly wasRejected?: () => boolean;
  /** Latest snapshot captured before `bindAtlasChannel` attached (e.g. while lazy-loading, #576). */
  readonly initialSnapshot?: AtlasSnapshot | null;
}

export interface AttachAtlasStoreOptions extends AtlasStoreOptions {
  /** Latest snapshot captured before `attachAtlasStore` ran (#576). */
  readonly initialSnapshot?: AtlasSnapshot | null;
  /** Latest snapshots keyed by `ringKey` captured before `attachAtlasStore` ran (#576). */
  readonly initialSnapshots?: ReadonlyMap<RingKey, AtlasSnapshot>;
}

function channelAtlasLink(sim: Channel<SimToMain, MainToSim>): AtlasSimLink {
  return {
    onAtlas: (listener) => sim.on('atlas', (msg) => listener(msg.snapshot)),
    sendLoadAtlas: (snapshot) => sim.send({ v: 1, type: 'loadAtlas', snapshot }),
  };
}

/**
 * Loads `activeRingKey` from `store` and posts it to sim via `loadAtlas`. Incoming `atlas`
 * messages that arrive while `load()` is still pending are held instead of saved so tearing
 * down mid-load cannot overwrite an existing stored record; once `load()` settles, early
 * updates are discarded if a stored record was restored or rejected (sim emits its
 * authoritative post-`loadAtlas` snapshot), or flushed into `save()` when storage was empty.
 * If an existing record was rejected as corrupt or from an unknown schema version, writes
 * remain suppressed for the lifetime of this binding so the stored record stays untouched.
 */
function isSnapshotForRing(snapshot: unknown, activeRingKey: RingKey): snapshot is AtlasSnapshot {
  return (
    typeof snapshot === 'object' &&
    snapshot !== null &&
    !Array.isArray(snapshot) &&
    Object.hasOwn(snapshot, 'ringKey') &&
    (snapshot as { ringKey?: unknown }).ringKey === activeRingKey
  );
}

export function bindAtlasChannel(
  link: AtlasSimLink,
  activeRingKey: RingKey,
  store: AtlasStore,
  opts: BindAtlasOptions = {},
): AtlasBinding {
  const safeOpts: BindAtlasOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  let stopped = false;
  let loadSettled = false;
  let rejectedForVisit = false;
  let earlySnapshot: AtlasSnapshot | null = isSnapshotForRing(
    safeOpts.initialSnapshot,
    activeRingKey,
  )
    ? safeOpts.initialSnapshot
    : null;

  let off: (() => void) | undefined;
  try {
    off = link.onAtlas((snapshot) => {
      if (stopped || !isSnapshotForRing(snapshot, activeRingKey)) {
        return;
      }
      if (!loadSettled) {
        earlySnapshot = snapshot;
        return;
      }
      if (rejectedForVisit) return;
      try {
        store.save(snapshot);
      } catch {
        // Storage failure must not throw inside sim listener callbacks.
      }
    });
  } catch {
    off = undefined;
  }

  const deliver = (snapshot: AtlasSnapshot | null): AtlasSnapshot | null => {
    if (stopped) {
      earlySnapshot = null;
      return null;
    }
    loadSettled = true;
    const buffered = earlySnapshot;
    earlySnapshot = null;
    if (snapshot === null) {
      try {
        if (safeOpts.wasRejected?.()) rejectedForVisit = true;
      } catch {
        // Ignore observer errors so loadAtlas still fires.
      }
    }
    try {
      link.sendLoadAtlas(snapshot);
    } catch {
      // Sim channel may be closed during teardown; avoid unhandled rejection on `ready`.
    }
    if (snapshot === null && !rejectedForVisit && buffered !== null) {
      try {
        store.save(buffered);
      } catch {
        // Storage failure must not turn `ready` into an unhandled rejection.
      }
    }
    return snapshot;
  };

  let loadPromise: Promise<AtlasSnapshot | null>;
  try {
    loadPromise = Promise.resolve(store.load(activeRingKey));
  } catch {
    loadPromise = Promise.resolve(null);
  }
  const ready = loadPromise.then(deliver, () => deliver(null));

  return {
    ready,
    stop() {
      if (stopped) return;
      stopped = true;
      earlySnapshot = null;
      try {
        off?.();
      } catch {
        // Isolate unsubscribe errors during teardown.
      }
    },
  };
}

/**
 * Attaches the browser-local IndexedDB atlas store to a started `App` (invoked after `setRing`
 * via the `app-atlas-store` feature flag). Returns a teardown callback that unsubscribes,
 * flushes any queued write, and releases the database handle.
 */
export function attachAtlasStore(
  app: Pick<App, 'spec' | 'sim' | 'onRingChange'>,
  opts: AttachAtlasStoreOptions = {},
): () => void {
  const safeOpts: AttachAtlasStoreOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  if (!app?.spec || !app.sim) return () => {};
  let activeKey: RingKey;
  try {
    activeKey = ringKey(app.spec);
  } catch {
    return () => {};
  }
  const link = channelAtlasLink(app.sim);
  let disposed = false;
  let currentVisit = { key: activeKey, rejected: false };
  const remainingInitialSnapshots =
    safeOpts.initialSnapshots instanceof Map ? new Map(safeOpts.initialSnapshots) : null;
  const consumeInitialSnapshot = (
    key: RingKey,
    fallback: AtlasSnapshot | null,
  ): AtlasSnapshot | null => {
    if (remainingInitialSnapshots?.has(key)) {
      const snap = remainingInitialSnapshots.get(key) ?? null;
      remainingInitialSnapshots.delete(key);
      return snap;
    }
    return fallback;
  };
  const store = createAtlasStore({
    ...safeOpts,
    onRejected: (rk, info) => {
      if (rk === currentVisit.key) currentVisit.rejected = true;
      try {
        safeOpts.onRejected?.(rk, info);
      } catch {
        // Isolate observer callback errors.
      }
    },
  });
  const firstVisit = currentVisit;
  let binding = bindAtlasChannel(link, activeKey, store, {
    wasRejected: () => firstVisit.rejected,
    initialSnapshot: consumeInitialSnapshot(activeKey, safeOpts.initialSnapshot ?? null),
  });

  let offRing: (() => void) | undefined;
  try {
    offRing = app.onRingChange?.((next) => {
      if (disposed || !next?.spec) return;
      let nextKey: RingKey;
      try {
        nextKey = ringKey(next.spec);
      } catch {
        return;
      }
      if (nextKey === activeKey) return;
      try {
        binding.stop();
      } catch {
        // Continue switching rings even if prior binding teardown throws.
      }
      void store.flush();
      activeKey = nextKey;
      const visit = { key: activeKey, rejected: false };
      currentVisit = visit;
      binding = bindAtlasChannel(link, activeKey, store, {
        wasRejected: () => visit.rejected,
        initialSnapshot: consumeInitialSnapshot(activeKey, null),
      });
    });
  } catch {
    // Isolate ring-change registration errors so initial ring persistence remains active.
  }

  return () => {
    if (disposed) return;
    disposed = true;
    try {
      offRing?.();
    } catch {
      // Isolate ring-change unsubscribe so binding & store still clean up.
    }
    try {
      binding.stop();
    } catch {
      // Isolate binding teardown so store flush & dispose still run.
    }
    void Promise.resolve()
      .then(() => store.flush())
      .catch(() => {})
      .finally(() => {
        try {
          store.dispose();
        } catch {
          // Isolate dispose errors on teardown.
        }
      });
  };
}

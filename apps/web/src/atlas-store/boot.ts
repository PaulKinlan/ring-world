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
export function bindAtlasChannel(
  link: AtlasSimLink,
  activeRingKey: RingKey,
  store: AtlasStore,
  opts: BindAtlasOptions = {},
): AtlasBinding {
  let stopped = false;
  let loadSettled = false;
  let rejectedForVisit = false;
  let earlySnapshot: AtlasSnapshot | null =
    opts.initialSnapshot && opts.initialSnapshot.ringKey === activeRingKey
      ? opts.initialSnapshot
      : null;

  const off = link.onAtlas((snapshot) => {
    if (stopped || snapshot.ringKey !== activeRingKey) return;
    if (!loadSettled) {
      earlySnapshot = snapshot;
      return;
    }
    if (rejectedForVisit) return;
    store.save(snapshot);
  });

  const deliver = (snapshot: AtlasSnapshot | null): AtlasSnapshot | null => {
    if (stopped) {
      earlySnapshot = null;
      return null;
    }
    loadSettled = true;
    const buffered = earlySnapshot;
    earlySnapshot = null;
    if (snapshot === null && opts.wasRejected?.()) {
      rejectedForVisit = true;
    }
    link.sendLoadAtlas(snapshot);
    if (snapshot === null && !rejectedForVisit && buffered !== null) {
      store.save(buffered);
    }
    return snapshot;
  };

  const ready = store.load(activeRingKey).then(deliver, () => deliver(null));

  return {
    ready,
    stop() {
      if (stopped) return;
      stopped = true;
      earlySnapshot = null;
      off();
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
  if (!app.spec || !app.sim) return () => {};
  const link = channelAtlasLink(app.sim);
  let disposed = false;
  let activeKey = ringKey(app.spec);
  let rejected = false;
  const store = createAtlasStore({
    ...opts,
    onRejected: (rk, info) => {
      if (rk === activeKey) rejected = true;
      opts.onRejected?.(rk, info);
    },
  });
  const initialSnapshot = opts.initialSnapshots?.get(activeKey) ?? opts.initialSnapshot ?? null;
  let binding = bindAtlasChannel(link, activeKey, store, {
    wasRejected: () => rejected,
    initialSnapshot,
  });

  const offRing = app.onRingChange?.((next) => {
    if (disposed) return;
    const nextKey = ringKey(next.spec);
    if (nextKey === activeKey) return;
    binding.stop();
    void store.flush();
    activeKey = nextKey;
    rejected = false;
    binding = bindAtlasChannel(link, activeKey, store, {
      wasRejected: () => rejected,
      initialSnapshot: opts.initialSnapshots?.get(activeKey) ?? null,
    });
  });

  return () => {
    if (disposed) return;
    disposed = true;
    offRing?.();
    binding.stop();
    void store.flush().finally(() => store.dispose());
  };
}

import type { MainToSim, RingKey, SimToMain } from '@arcward/core';
import { ringKey } from '@arcward/ringspec';
import type { Channel } from '@arcward/transport';
import type { App } from '../app.ts';
import type { AtlasSimMessage, AtlasSnapshot, LoadAtlasMainMessage } from './contract-mirror.ts';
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
}

function isEmptySnapshot(snapshot: AtlasSnapshot): boolean {
  return (
    snapshot.entries.length === 0 &&
    snapshot.waypoints.length === 0 &&
    snapshot.sectorsVisited === 0
  );
}

// TODO(#456): Remove this narrow bridge once `MainToSim` / `SimToMain` include `loadAtlas` and `atlas`.
type UntypedAtlasChannel = {
  on(type: 'atlas', fn: (msg: AtlasSimMessage) => void): () => void;
  send(msg: LoadAtlasMainMessage): void;
};

function channelAtlasLink(sim: Channel<SimToMain, MainToSim>): AtlasSimLink {
  const ch = sim as unknown as UntypedAtlasChannel;
  return {
    onAtlas: (listener) => ch.on('atlas', (msg) => listener(msg.snapshot)),
    sendLoadAtlas: (snapshot) => ch.send({ v: 1, type: 'loadAtlas', snapshot }),
  };
}

/**
 * Loads `activeRingKey` from `store` and posts it to sim via `loadAtlas`, subscribing first so
 * every subsequent `atlas` update for that ring is saved. If an existing record was rejected as
 * corrupt or from an unknown schema version, an empty snapshot echoed right after `loadAtlas(null)`
 * is ignored so the original record stays untouched in IndexedDB.
 */
export function bindAtlasChannel(
  link: AtlasSimLink,
  activeRingKey: RingKey,
  store: AtlasStore,
  opts: BindAtlasOptions = {},
): AtlasBinding {
  let stopped = false;
  let clearedRejected = false;

  const off = link.onAtlas((snapshot) => {
    if (stopped || snapshot.ringKey !== activeRingKey) return;
    if (!clearedRejected && opts.wasRejected?.()) {
      if (isEmptySnapshot(snapshot)) return;
      clearedRejected = true;
    }
    store.save(snapshot);
  });

  const deliver = (snapshot: AtlasSnapshot | null): AtlasSnapshot | null => {
    if (stopped) return null;
    link.sendLoadAtlas(snapshot);
    return snapshot;
  };

  const ready = store.load(activeRingKey).then(deliver, () => deliver(null));

  return {
    ready,
    stop() {
      if (stopped) return;
      stopped = true;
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
  app: Pick<App, 'spec' | 'sim'>,
  opts: AtlasStoreOptions = {},
): () => void {
  if (!app.spec || !app.sim) return () => {};
  const activeKey = ringKey(app.spec);
  let rejected = false;
  const store = createAtlasStore({
    ...opts,
    onRejected: (rk, info) => {
      if (rk === activeKey) rejected = true;
      opts.onRejected?.(rk, info);
    },
  });
  const binding = bindAtlasChannel(channelAtlasLink(app.sim), activeKey, store, {
    wasRejected: () => rejected,
  });
  return () => {
    binding.stop();
    void store.flush().finally(() => store.dispose());
  };
}

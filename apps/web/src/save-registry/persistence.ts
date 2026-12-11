// Browser storage persistence requests (`navigator.storage.persist()` / `.persisted()`) for #4858.
// Requests persistence at most once per session after a meaningful player save (digging,
// building, journal observation, cairn, marking, artifact, echo-stone, or postcard) and
// exposes live status + telemetry grant-rate tracking for Options.
import { obs } from '@arcward/obs';

export const STORAGE_PERSISTENCE_CHANGE_EVENT = 'arcward:storage-persistence';

export type StoragePersistenceStatus =
  | 'unknown'
  | 'unsupported'
  | 'not-persisted'
  | 'granted'
  | 'denied';

export type StoragePersistenceTrigger = 'auto' | 'manual';

export type StoragePersistenceOutcome =
  | 'granted'
  | 'denied'
  | 'already-granted'
  | 'unsupported'
  | 'error';

export type StoragePersistenceReason =
  | 'digging'
  | 'building'
  | 'journal'
  | 'cairns'
  | 'world-markings'
  | 'artifacts'
  | 'echo-stones'
  | 'postcard'
  | 'options'
  | (string & {});

export interface StorageManagerLike {
  persisted?: () => Promise<boolean>;
  persist?: () => Promise<boolean>;
}

export interface StorageLikeNavigator {
  readonly storage?: StorageManagerLike | null;
}

export interface StoragePersistenceSnapshot {
  readonly status: StoragePersistenceStatus;
  readonly supported: boolean;
  readonly persisted: boolean | null;
  readonly requested: boolean;
  readonly lastReason: string | null;
  readonly lastTrigger: StoragePersistenceTrigger | null;
}

export interface StoragePersistenceControllerOptions {
  readonly nav?: StorageLikeNavigator | null;
  readonly eventTarget?: EventTarget | null;
  readonly reportEvent?: (name: string, attrs?: Record<string, string | number | boolean>) => void;
  readonly reportCount?: (name: string, n?: number) => void;
}

export interface StoragePersistenceController {
  getSnapshot(): StoragePersistenceSnapshot;
  check(): Promise<StoragePersistenceSnapshot>;
  requestOnce(reason: StoragePersistenceReason): Promise<StoragePersistenceSnapshot>;
  request(
    reason?: StoragePersistenceReason,
    trigger?: StoragePersistenceTrigger,
  ): Promise<StoragePersistenceSnapshot>;
  subscribe(listener: (snapshot: StoragePersistenceSnapshot) => void): () => void;
  reset(): void;
}

function defaultNavigator(): StorageLikeNavigator | null {
  try {
    return typeof navigator === 'undefined' ? null : (navigator as unknown as StorageLikeNavigator);
  } catch {
    return null;
  }
}

function defaultEventTarget(): EventTarget | null {
  try {
    return typeof document === 'undefined' ? null : document;
  } catch {
    return null;
  }
}

function safeStorageManager(nav: StorageLikeNavigator | null): StorageManagerLike | null {
  if (!nav || typeof nav !== 'object') return null;
  try {
    const s = nav.storage;
    return s && typeof s === 'object' ? s : null;
  } catch {
    return null;
  }
}

function normalizeReason(reason: unknown): string {
  if (typeof reason !== 'string') return 'save';
  const trimmed = reason.trim();
  if (trimmed.length === 0 || trimmed.length > 48) return 'save';
  return trimmed;
}

function defaultObsEvent(name: string, attrs?: Record<string, string | number | boolean>): void {
  try {
    obs.event(name, attrs);
  } catch {
    // Telemetry must never break persistence requests.
  }
}

function defaultObsCount(name: string, n = 1): void {
  try {
    obs.count(name, n);
  } catch {
    // Telemetry must never break persistence requests.
  }
}

function initialSnapshot(): StoragePersistenceSnapshot {
  return {
    status: 'unknown',
    supported: false,
    persisted: null,
    requested: false,
    lastReason: null,
    lastTrigger: null,
  };
}

export function createStoragePersistenceController(
  opts: StoragePersistenceControllerOptions = {},
): StoragePersistenceController {
  const safeOpts: StoragePersistenceControllerOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const emitEvent = safeOpts.reportEvent ?? defaultObsEvent;
  const emitCount = safeOpts.reportCount ?? defaultObsCount;

  let snapshot = initialSnapshot();
  let autoDone = false;
  let inFlightAuto: Promise<StoragePersistenceSnapshot> | null = null;
  let inFlightManual: Promise<StoragePersistenceSnapshot> | null = null;
  let generation = 0;
  const listeners = new Set<(snap: StoragePersistenceSnapshot) => void>();

  const resolveNavigator = (): StorageLikeNavigator | null =>
    safeOpts.nav === undefined ? defaultNavigator() : safeOpts.nav;

  const resolveEventTarget = (): EventTarget | null =>
    safeOpts.eventTarget === undefined ? defaultEventTarget() : safeOpts.eventTarget;

  const commit = (next: StoragePersistenceSnapshot, gen: number): StoragePersistenceSnapshot => {
    if (gen !== generation) return snapshot;
    const changed =
      next.status !== snapshot.status ||
      next.supported !== snapshot.supported ||
      next.persisted !== snapshot.persisted ||
      next.requested !== snapshot.requested ||
      next.lastReason !== snapshot.lastReason ||
      next.lastTrigger !== snapshot.lastTrigger;
    snapshot = next;
    if (!changed) return snapshot;
    for (const listener of [...listeners]) {
      try {
        listener(snapshot);
      } catch {
        // Isolate subscriber errors cleanly.
      }
    }
    const target = resolveEventTarget();
    if (target && typeof CustomEvent === 'function') {
      try {
        target.dispatchEvent(
          new CustomEvent<StoragePersistenceSnapshot>(STORAGE_PERSISTENCE_CHANGE_EVENT, {
            detail: snapshot,
          }),
        );
      } catch {
        // Ignore stub EventTarget errors.
      }
    }
    return snapshot;
  };

  const recordOutcome = (
    outcome: StoragePersistenceOutcome,
    trigger: StoragePersistenceTrigger,
    reason: string,
    granted: boolean,
  ): void => {
    const metric = outcome === 'already-granted' ? 'already_granted' : outcome;
    emitCount(`storage.persist.${metric}`, 1);
    emitEvent('storage.persist', { outcome, granted, trigger, reason });
  };

  const check = async (): Promise<StoragePersistenceSnapshot> => {
    const gen = generation;
    const mgr = safeStorageManager(resolveNavigator());
    const hasPersist = typeof mgr?.persist === 'function';
    const hasPersisted = typeof mgr?.persisted === 'function';
    if (!hasPersisted) {
      const nextStatus: StoragePersistenceStatus =
        snapshot.status === 'denied' && hasPersist
          ? 'denied'
          : hasPersist
            ? 'not-persisted'
            : 'unsupported';
      return commit(
        {
          ...snapshot,
          status: nextStatus,
          supported: hasPersist,
          persisted: hasPersist ? snapshot.persisted : null,
        },
        gen,
      );
    }
    try {
      const persisted = Boolean(await mgr.persisted?.());
      if (gen !== generation) return snapshot;
      const nextStatus: StoragePersistenceStatus = persisted
        ? 'granted'
        : hasPersist
          ? snapshot.status === 'denied'
            ? 'denied'
            : 'not-persisted'
          : 'unsupported';
      return commit(
        {
          ...snapshot,
          status: nextStatus,
          supported: hasPersist || persisted,
          persisted,
        },
        gen,
      );
    } catch {
      return commit(
        {
          ...snapshot,
          status: hasPersist
            ? snapshot.status === 'denied'
              ? 'denied'
              : 'not-persisted'
            : 'unsupported',
          supported: hasPersist,
          persisted: null,
        },
        gen,
      );
    }
  };

  const performRequest = async (
    rawReason: StoragePersistenceReason,
    trigger: StoragePersistenceTrigger,
  ): Promise<StoragePersistenceSnapshot> => {
    const gen = generation;
    const reason = normalizeReason(rawReason);
    const mgr = safeStorageManager(resolveNavigator());
    const hasPersist = typeof mgr?.persist === 'function';
    const hasPersisted = typeof mgr?.persisted === 'function';

    if (hasPersisted) {
      try {
        const already = Boolean(await mgr.persisted?.());
        if (gen !== generation) return snapshot;
        if (already) {
          recordOutcome('already-granted', trigger, reason, true);
          return commit(
            {
              status: 'granted',
              supported: true,
              persisted: true,
              requested: true,
              lastReason: reason,
              lastTrigger: trigger,
            },
            gen,
          );
        }
      } catch {
        // Ignore read probe failure and fall through to persist() if available.
      }
    }

    if (!hasPersist) {
      recordOutcome('unsupported', trigger, reason, false);
      return commit(
        {
          status: 'unsupported',
          supported: false,
          persisted: null,
          requested: true,
          lastReason: reason,
          lastTrigger: trigger,
        },
        gen,
      );
    }

    emitCount('storage.persist.attempt', 1);
    try {
      const granted = Boolean(await mgr.persist?.());
      if (gen !== generation) return snapshot;
      recordOutcome(granted ? 'granted' : 'denied', trigger, reason, granted);
      return commit(
        {
          status: granted ? 'granted' : 'denied',
          supported: true,
          persisted: granted,
          requested: true,
          lastReason: reason,
          lastTrigger: trigger,
        },
        gen,
      );
    } catch {
      if (gen !== generation) return snapshot;
      recordOutcome('error', trigger, reason, false);
      return commit(
        {
          status: 'denied',
          supported: true,
          persisted: false,
          requested: true,
          lastReason: reason,
          lastTrigger: trigger,
        },
        gen,
      );
    }
  };

  const request = (
    reason: StoragePersistenceReason = 'options',
    trigger: StoragePersistenceTrigger = 'manual',
  ): Promise<StoragePersistenceSnapshot> => {
    if (inFlightManual !== null) return inFlightManual;
    if (trigger === 'auto' && inFlightAuto !== null) return inFlightAuto;
    const gen = generation;
    const run = performRequest(reason, trigger).finally(() => {
      if (gen === generation && inFlightManual === run) inFlightManual = null;
    });
    inFlightManual = run;
    if (trigger === 'auto') autoDone = true;
    return run;
  };

  const requestOnce = (reason: StoragePersistenceReason): Promise<StoragePersistenceSnapshot> => {
    if (autoDone || snapshot.status === 'granted') {
      return Promise.resolve(snapshot);
    }
    if (inFlightAuto !== null) return inFlightAuto;
    if (inFlightManual !== null) {
      autoDone = true;
      return inFlightManual;
    }
    const gen = generation;
    const run = performRequest(reason, 'auto').finally(() => {
      if (gen === generation && inFlightAuto === run) inFlightAuto = null;
      if (gen === generation) autoDone = true;
    });
    inFlightAuto = run;
    return run;
  };

  return {
    getSnapshot: () => snapshot,
    check,
    requestOnce,
    request,
    subscribe(listener) {
      if (typeof listener !== 'function') return () => {};
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    reset() {
      generation += 1;
      autoDone = false;
      inFlightAuto = null;
      inFlightManual = null;
      listeners.clear();
      snapshot = initialSnapshot();
    },
  };
}

const defaultController = createStoragePersistenceController();

export function getStoragePersistenceSnapshot(): StoragePersistenceSnapshot {
  return defaultController.getSnapshot();
}

export function checkStoragePersistence(): Promise<StoragePersistenceSnapshot> {
  return defaultController.check();
}

export function requestPersistentStorageOnce(
  reason: StoragePersistenceReason,
): Promise<StoragePersistenceSnapshot> {
  return defaultController.requestOnce(reason);
}

export function requestPersistentStorage(
  reason: StoragePersistenceReason = 'options',
): Promise<StoragePersistenceSnapshot> {
  return defaultController.request(reason, 'manual');
}

export function subscribeStoragePersistence(
  listener: (snapshot: StoragePersistenceSnapshot) => void,
): () => void {
  return defaultController.subscribe(listener);
}

export function resetStoragePersistenceForTests(): void {
  defaultController.reset();
}

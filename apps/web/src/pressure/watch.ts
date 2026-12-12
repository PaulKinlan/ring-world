// web-pressure-signal (#4902, idea W5, design 45): the machine's compute pressure, from
// the browser's Compute Pressure API (`PressureObserver`, Chrome 125+ on desktop).
//
// `watchPressure(cb)` calls `cb` with `{ state, source, at }` when the browser reports a
// pressure state, at most once a second per source. It does nothing where the API is
// missing (phones, other browsers) or refused, and it does not observe while the page is
// hidden. It only reads the signal; nothing here changes quality (`web-pressure-governor`).

export type PressureState = 'nominal' | 'fair' | 'serious' | 'critical';

export interface PressureSample {
  readonly state: PressureState;
  /** Which signal: `cpu` is the only one Chrome exposes today. */
  readonly source: string;
  /** When the browser took the reading: ms on the page's `performance.now()` clock. */
  readonly at: number;
}

const LEVELS: Readonly<Record<string, number>> = { nominal: 0, fair: 1, serious: 2, critical: 3 };

/** 0 (nominal) to 3 (critical); undefined for a state this code does not know. */
export function pressureLevel(state: string): number | undefined {
  return Object.hasOwn(LEVELS, state) ? LEVELS[state] : undefined;
}

interface PressureRecordLike {
  readonly source: string;
  readonly state: string;
  readonly time: number;
}
interface PressureObserverLike {
  observe(source: string, options?: { sampleInterval?: number }): Promise<void> | void;
  disconnect(): void;
}
export interface PressureObserverCtor {
  new (cb: (records: PressureRecordLike[]) => void): PressureObserverLike;
  // A static attribute in Chrome; earlier drafts of the specification had a method.
  readonly knownSources?: readonly string[] | (() => readonly string[]);
}
interface FeaturePolicyLike {
  allowsFeature?(feature: string): boolean;
}

interface PermissionsQueryResultLike {
  readonly state?: string;
}

interface PermissionsLike {
  query?(descriptor: { name: string }): Promise<PermissionsQueryResultLike>;
}

interface DocLike {
  readonly hidden?: boolean;
  readonly permissionsPolicy?: FeaturePolicyLike | undefined;
  readonly featurePolicy?: FeaturePolicyLike | undefined;
  addEventListener?(type: 'visibilitychange', fn: () => void): void;
  removeEventListener?(type: 'visibilitychange', fn: () => void): void;
}

/** Why Compute Pressure observation was unavailable even though `PressureObserver` exists. */
export type PressureUnavailableReason = 'policy' | 'permission' | 'observe-refused';

export interface WatchPressureOptions {
  /** Called at most once if the browser exposes `PressureObserver` but blocks observation. */
  readonly onUnavailable?: ((reason: PressureUnavailableReason) => void) | undefined;
}

/** What `watchPressure` reads from the page; tests pass stand-ins. */
export interface PressureEnv {
  readonly PressureObserver?: PressureObserverCtor | undefined;
  readonly doc?: DocLike | undefined;
  readonly permissions?: PermissionsLike | undefined;
}

/** How often the browser may report, ms. */
export const PRESSURE_SAMPLE_MS = 1000;

function browserEnv(): PressureEnv {
  const g = globalThis as {
    PressureObserver?: PressureObserverCtor;
    document?: DocLike;
    navigator?: { permissions?: PermissionsLike };
  };
  return {
    PressureObserver: g.PressureObserver,
    doc: g.document,
    permissions: g.navigator?.permissions,
  };
}

/**
 * Checks synchronous Permissions Policy / Feature Policy APIs before constructing a
 * `PressureObserver`, so blocked documents never emit a permissions-policy-violation report.
 */
export function isPressurePolicyAllowed(doc?: DocLike): boolean {
  try {
    if (typeof doc?.permissionsPolicy?.allowsFeature === 'function') {
      if (!doc.permissionsPolicy.allowsFeature('compute-pressure')) return false;
    }
    if (typeof doc?.featurePolicy?.allowsFeature === 'function') {
      if (!doc.featurePolicy.allowsFeature('compute-pressure')) return false;
    }
  } catch {
    return true;
  }
  return true;
}

/** The sources this browser can report (`['cpu']` in Chrome); empty where the API is missing. */
export function pressureSources(env: PressureEnv = browserEnv()): string[] {
  const ctor = env.PressureObserver;
  if (typeof ctor !== 'function') return [];
  try {
    const known = typeof ctor.knownSources === 'function' ? ctor.knownSources() : ctor.knownSources;
    return Array.isArray(known) ? known.filter((s) => typeof s === 'string') : ['cpu'];
  } catch {
    return ['cpu'];
  }
}

/** Starts watching; returns a function that stops. Safe to call anywhere. */
export function watchPressure(
  cb: (sample: PressureSample) => void,
  env: PressureEnv = browserEnv(),
  opts?: WatchPressureOptions,
): () => void {
  const Ctor = env.PressureObserver;
  const sources = pressureSources(env);
  if (typeof Ctor !== 'function' || sources.length === 0) return () => {};
  const doc = env.doc;

  let unavailableReported = false;
  const notifyUnavailable = (reason: PressureUnavailableReason): void => {
    if (unavailableReported) return;
    unavailableReported = true;
    try {
      opts?.onUnavailable?.(reason);
    } catch {
      // Never propagate telemetry callback failures into page setup.
    }
  };

  if (!isPressurePolicyAllowed(doc)) {
    notifyUnavailable('policy');
    return () => {};
  }

  let stopped = false;
  let permanentlyRefused = false;
  let permissionChecked = typeof env.permissions?.query !== 'function';
  let permissionInFlight = false;
  let observer: PressureObserverLike | undefined;

  const disconnect = (): void => {
    const o = observer;
    observer = undefined;
    try {
      o?.disconnect();
    } catch {
      // Nothing to do: the observer is dropped either way.
    }
  };

  const onVisibility = (): void => {
    if (doc?.hidden) disconnect();
    else connect();
  };

  const refuseForever = (reason: PressureUnavailableReason): void => {
    if (permanentlyRefused) return;
    permanentlyRefused = true;
    doc?.removeEventListener?.('visibilitychange', onVisibility);
    disconnect();
    notifyUnavailable(reason);
  };

  const connectNow = (): void => {
    if (stopped || permanentlyRefused || observer || doc?.hidden) return;
    let mine: PressureObserverLike;
    try {
      mine = new Ctor((records) => {
        if (stopped || observer !== mine) return;
        for (const r of records) {
          if (pressureLevel(r.state) === undefined) continue;
          cb({ state: r.state as PressureState, source: r.source, at: r.time });
        }
      });
    } catch {
      refuseForever('observe-refused');
      return;
    }
    observer = mine;
    let pending = sources.length;
    let succeeded = 0;
    const finishOne = (ok: boolean): void => {
      if (ok) succeeded += 1;
      pending -= 1;
      if (pending === 0 && succeeded === 0 && !stopped && observer === mine) {
        refuseForever('observe-refused');
      }
    };
    for (const source of sources) {
      let result: Promise<void> | void;
      try {
        result = mine.observe(source, { sampleInterval: PRESSURE_SAMPLE_MS });
      } catch {
        finishOne(false);
        continue;
      }
      if (result != null && typeof (result as PromiseLike<void>).then === 'function') {
        Promise.resolve(result).then(
          () => finishOne(true),
          () => finishOne(false),
        );
      } else {
        finishOne(true);
      }
    }
  };

  const connect = (): void => {
    if (stopped || permanentlyRefused || observer || doc?.hidden) return;
    if (permissionChecked) {
      connectNow();
      return;
    }
    if (permissionInFlight) return;
    permissionInFlight = true;
    const query = env.permissions?.query;
    if (typeof query !== 'function') {
      permissionChecked = true;
      permissionInFlight = false;
      connectNow();
      return;
    }
    let pendingQuery: Promise<PermissionsQueryResultLike>;
    try {
      pendingQuery = Promise.resolve(query.call(env.permissions, { name: 'compute-pressure' }));
    } catch {
      permissionChecked = true;
      permissionInFlight = false;
      connectNow();
      return;
    }
    void pendingQuery.then(
      (status) => {
        permissionInFlight = false;
        permissionChecked = true;
        if (stopped || permanentlyRefused) return;
        if (status?.state === 'denied') {
          refuseForever('permission');
          return;
        }
        connectNow();
      },
      () => {
        // Browsers whose PermissionName enum omits `'compute-pressure'` throw TypeError:
        // fall through and let `observe()` decide.
        permissionInFlight = false;
        permissionChecked = true;
        if (stopped || permanentlyRefused) return;
        connectNow();
      },
    );
  };

  doc?.addEventListener?.('visibilitychange', onVisibility);
  connect();

  return () => {
    if (stopped) return;
    stopped = true;
    doc?.removeEventListener?.('visibilitychange', onVisibility);
    disconnect();
  };
}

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
interface DocLike {
  readonly hidden?: boolean;
  addEventListener?(type: 'visibilitychange', fn: () => void): void;
  removeEventListener?(type: 'visibilitychange', fn: () => void): void;
}

/** What `watchPressure` reads from the page; tests pass stand-ins. */
export interface PressureEnv {
  readonly PressureObserver?: PressureObserverCtor | undefined;
  readonly doc?: DocLike | undefined;
}

/** How often the browser may report, ms. */
export const PRESSURE_SAMPLE_MS = 1000;

function browserEnv(): PressureEnv {
  const g = globalThis as { PressureObserver?: PressureObserverCtor; document?: DocLike };
  return { PressureObserver: g.PressureObserver, doc: g.document };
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
): () => void {
  const Ctor = env.PressureObserver;
  const sources = pressureSources(env);
  if (typeof Ctor !== 'function' || sources.length === 0) return () => {};
  const doc = env.doc;

  let stopped = false;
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

  const connect = (): void => {
    if (stopped || observer || doc?.hidden) return;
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
      return;
    }
    observer = mine;
    for (const source of sources) {
      try {
        // Refused (permissions policy) or unsupported on this machine: stay silent.
        void Promise.resolve(mine.observe(source, { sampleInterval: PRESSURE_SAMPLE_MS })).catch(
          () => {},
        );
      } catch {
        // Same, for a browser that throws instead of rejecting.
      }
    }
  };

  const onVisibility = (): void => {
    if (doc?.hidden) disconnect();
    else connect();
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

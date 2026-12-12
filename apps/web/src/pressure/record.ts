// web-pressure-signal (#4902): sends the pressure state to obs so it can be compared with
// frame times before any rule acts on it (design 45, choice CP1: record first).
//
//   web.pressure.state        gauge, 0 (nominal) to 3 (critical), set once a second while
//                             the page is visible; obs sends the latest value of each
//                             flush window, as a `count` record.
//   web.pressure.transitions  counter, +1 each time the state changes.
//   web.pressure.start        event, the first reading after start or after the page is
//                             shown again: { state, level, source }.
//   web.pressure.change       event, each change, with its exact time:
//                             { from, to, level, source }.
//
// The names are outside the shared metric table on purpose (`classifyMetric` gives null):
// they are recorded and sent, and the frame HUD does not draw them.
import {
  type PressureEnv,
  type PressureSample,
  type PressureState,
  pressureLevel,
  type WatchPressureOptions,
  watchPressure,
} from './watch.ts';

export const PRESSURE_STATE_METRIC = 'web.pressure.state';
export const PRESSURE_TRANSITIONS_METRIC = 'web.pressure.transitions';
export const PRESSURE_START_EVENT = 'web.pressure.start';
export const PRESSURE_CHANGE_EVENT = 'web.pressure.change';
export const PRESSURE_UNAVAILABLE_EVENT = 'pressure.unavailable';

/** One sample a second. */
export const PRESSURE_RECORD_MS = 1000;

export interface PressureRecorderDeps {
  readonly obs: {
    gauge(name: string, v: number): void;
    count(name: string, v: number): void;
    event(name: string, data?: Record<string, unknown>): void;
  };
  /** Default: the browser's `watchPressure`. */
  readonly watch?: (
    cb: (s: PressureSample) => void,
    env?: PressureEnv,
    opts?: WatchPressureOptions,
  ) => () => void;
  /** Optional `PressureEnv` passed through to `watch` (used by tests). */
  readonly env?: PressureEnv | undefined;
  /** Default: `setInterval`. Returns the function that stops it. */
  readonly every?: (fn: () => void, ms: number) => () => void;
  /** Default: `document`. */
  readonly doc?: { readonly hidden?: boolean } | undefined;
}

function everyInterval(fn: () => void, ms: number): () => void {
  const id = setInterval(fn, ms);
  return () => clearInterval(id);
}

/** Starts recording; returns a function that stops. */
export function recordPressure(deps: PressureRecorderDeps): () => void {
  const { obs } = deps;
  const doc = deps.doc ?? (globalThis as { document?: { hidden?: boolean } }).document;
  // With several sources, the state recorded is that of the first one that reports.
  let source: string | undefined;
  let state: PressureState | undefined;
  let stopped = false;

  const stopWatch = (deps.watch ?? watchPressure)(
    (s) => {
      if (stopped) return;
      if (source !== undefined && s.source !== source) return;
      source = s.source;
      const level = pressureLevel(s.state) ?? 0;
      if (state === undefined) {
        obs.event(PRESSURE_START_EVENT, { state: s.state, level, source: s.source });
      } else if (s.state !== state) {
        obs.count(PRESSURE_TRANSITIONS_METRIC, 1);
        obs.event(PRESSURE_CHANGE_EVENT, { from: state, to: s.state, level, source: s.source });
      }
      state = s.state;
    },
    deps.env,
    {
      onUnavailable: (reason) => {
        if (!stopped) obs.event(PRESSURE_UNAVAILABLE_EVENT, { reason });
      },
    },
  );

  const stopTimer = (deps.every ?? everyInterval)(() => {
    if (stopped) return;
    if (doc?.hidden) {
      // The watch is off while hidden; what it last said is stale by the time we return.
      state = undefined;
      return;
    }
    if (state === undefined) return;
    obs.gauge(PRESSURE_STATE_METRIC, pressureLevel(state) ?? 0);
  }, PRESSURE_RECORD_MS);

  return () => {
    if (stopped) return;
    stopped = true;
    stopTimer();
    stopWatch();
  };
}

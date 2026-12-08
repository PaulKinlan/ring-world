// The walking skeleton (task walking-skeleton): the one place that starts the real game
// page with no stand-ins. startApp (app.ts) does the boot: obs hub, the real render and
// sim workers (src/workers/, from @arcward/render and @arcward/sim), snapshots shared or
// copied, @arcward/input. This adds the feature flags around it: each flag in
// `?flags=` that has a file in src/flags/ changes the boot options first, then switches
// its work on once the workers have started.
import { parseFlags } from '@arcward/core';
import { obs } from '@arcward/obs';
import { type App, type AppOptions, startApp } from '../app.ts';
import { allFlags, type FeatureFlag, flagsOn } from './flags.ts';

/**
 * Flags every worker gets until real content replaces them (removed by m1-integration):
 * the debug grid, so the page is never an empty black screen. `?flags=no-debug-grid`
 * turns it off.
 */
export const SKELETON_DEFAULT_FLAGS: readonly string[] = ['debug-grid'];

/** Shown once the first frame is drawn, until the player presses something. */
export const SKELETON_HINT =
  'Walking skeleton: only the debug grid so far. Click to look around, press F to fly, then W A S D move, Space goes up and C goes down.';
/** Shown if no frame has been drawn this long after the workers started. */
export const NO_FRAME_MS = 8000;
export const NO_FRAME_MESSAGE =
  'Nothing has been drawn yet: the renderer started but has not produced a frame. Reload the page; if it stays like this, the telemetry for this session says why.';

export interface Skeleton {
  readonly app: App;
  /** The flags with a file in src/flags/ that this page switched on. */
  readonly flags: readonly FeatureFlag[];
  /** Resolves once every flag's `apply` has run, or false if the game could not start. */
  readonly applied: Promise<boolean>;
  stop(): void;
}

export function startSkeleton(
  opts: AppOptions,
  flags: readonly FeatureFlag[] = allFlags(),
): Skeleton {
  const loc = opts.location ?? globalThis.location;
  const requested = parseFlags(loc.search);
  const on = flagsOn(requested, flags);
  const boot: AppOptions = {
    ...opts,
    workerFlags: [
      ...(opts.workerFlags ?? []),
      ...SKELETON_DEFAULT_FLAGS.filter((f) => !requested.has(`no-${f}`)),
    ],
  };
  for (const f of on) f.configure?.(boot);
  const app = startApp(boot);
  if (on.length > 0) obs.event('skeleton.flags', { on: on.map((f) => f.name).join(',') });

  const stops: Array<() => void> = [];
  let stopped = false;
  const applied = app.started.then((ok) => {
    if (!ok || stopped) return false;
    stops.push(statusMessages(app, opts.message));
    for (const f of on) {
      try {
        const off = f.apply?.(app);
        if (typeof off === 'function') stops.push(off);
      } catch (e) {
        // One broken flag must not take the page down with it.
        obs.error(e, { kind: 'flag.apply', flag: f.name });
      }
    }
    return true;
  });

  const skeleton: Skeleton = {
    app,
    flags: on,
    applied,
    stop() {
      stopped = true;
      for (const s of stops.splice(0).reverse()) s();
      app.stop();
    },
  };
  // Development builds only: tools (tools/bench/gpu-checks/walking-skeleton.ts) reach the
  // running page here, e.g. to add an obs sink. Production builds drop this branch.
  if (opts.dev ?? import.meta.env.DEV) {
    (globalThis as { __arcwardSkeleton?: Skeleton }).__arcwardSkeleton = skeleton;
  }
  return skeleton;
}

/**
 * Never a silent black screen: a hint once the first frame is drawn, a warning if none is
 * drawn in NO_FRAME_MS. Boot errors that startApp already shows are left alone.
 */
function statusMessages(app: App, el: HTMLElement): () => void {
  const showing = () => !el.hidden && el.dataset.kind !== undefined && el.dataset.kind !== 'info';
  const show = (text: string, kind: 'info' | 'warning') => {
    if (showing()) return;
    el.textContent = text;
    el.dataset.kind = kind;
    el.hidden = false;
  };
  const hideHint = () => {
    if (el.dataset.kind === 'info') el.hidden = true;
  };
  let drawn = false;
  const timer = setTimeout(() => {
    if (drawn) return;
    show(NO_FRAME_MESSAGE, 'warning');
    obs.event('skeleton.no-frame', { ms: NO_FRAME_MS });
  }, NO_FRAME_MS);
  void app.firstFrame.then(() => {
    drawn = true;
    clearTimeout(timer);
    if (el.dataset.kind === 'warning' && el.textContent === NO_FRAME_MESSAGE) el.hidden = true;
    show(SKELETON_HINT, 'info');
  });
  addEventListener('keydown', hideHint, { once: true });
  return () => {
    clearTimeout(timer);
    removeEventListener('keydown', hideHint);
  };
}

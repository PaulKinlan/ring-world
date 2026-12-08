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
  const on = flagsOn(parseFlags(loc.search), flags);
  const boot: AppOptions = { ...opts };
  for (const f of on) f.configure?.(boot);
  const app = startApp(boot);
  if (on.length > 0) obs.event('skeleton.flags', { on: on.map((f) => f.name).join(',') });

  const stops: Array<() => void> = [];
  let stopped = false;
  const applied = app.started.then((ok) => {
    if (!ok || stopped) return false;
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

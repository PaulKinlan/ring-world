// Deterministic clock freeze for `?benchShot=1` reference captures (#5410).
// Without freezing `sim`'s clock, `timeS` advances at `timeScale = 1` across `firstFrame`,
// `settleMs`, and tile-upload waits, shifting wind-driven tree sway and water wave phase
// between cold and warm runs.
import { type MainToSim, PROTOCOL_VERSION, type RingPos, type RingSpec } from '@arcward/core';
import { DEFAULT_START_DAY_FRACTION } from '../app.ts';
import { timeForT } from '../world.ts';

/** Minimal `App` slice needed to freeze the simulation clock for a `?benchShot=1` capture. */
interface BenchShotClockAppLike {
  readonly sim?: { send(msg: MainToSim): void } | undefined;
  readonly spec?: RingSpec | undefined;
  readonly flags?: readonly string[] | undefined;
  readonly address?: { readonly t?: number; readonly flags?: readonly string[] } | undefined;
  readonly readCurrentView?:
    | (() => { readonly pos: RingPos; readonly timeS: number } | null)
    | undefined;
  readonly readLiveView?: (() => { readonly pos: RingPos } | null) | undefined;
}

interface FreezeBenchShotClockOptions {
  /**
   * Day fraction (`?t=`) captured from the initial address before `sim` ticks can sync the URL.
   * Defaults to `app.address?.t ?? DEFAULT_START_DAY_FRACTION`.
   */
  readonly initialDayFraction?: number | undefined;
}

interface FreezeBenchShotClockResult {
  readonly frozen: boolean;
  readonly timeS: number | undefined;
}

/**
 * Computes the deterministic target `timeS` for a `?benchShot=1` capture so any ticks elapsed
 * between `sendRing` and `app.started` are reset back to the requested `?t=` timestamp.
 */
export function resolveBenchShotTargetTimeS(
  app: BenchShotClockAppLike | null | undefined,
  opts: FreezeBenchShotClockOptions = {},
): number | undefined {
  if (!app) return undefined;
  const view = app.readCurrentView?.() ?? null;
  const pos = view?.pos ?? app.readLiveView?.()?.pos;
  const rawT = opts.initialDayFraction !== undefined ? opts.initialDayFraction : app.address?.t;
  const dayFraction =
    typeof rawT === 'number' && Number.isFinite(rawT) ? rawT : DEFAULT_START_DAY_FRACTION;
  if (app.spec && pos) {
    const computed = timeForT(app.spec, pos, dayFraction, app.flags ?? app.address?.flags);
    if (Number.isFinite(computed)) return computed;
  }
  if (view && typeof view.timeS === 'number' && Number.isFinite(view.timeS)) {
    return view.timeS;
  }
  return undefined;
}

/**
 * Freezes `sim` at `timeScale = 0` and re-pins `timeS` to the capture's target timestamp.
 * Safe when `app` or `app.sim` is missing (returns `{ frozen: false, timeS: undefined }`).
 */
export function freezeBenchShotClock(
  app: BenchShotClockAppLike | null | undefined,
  opts: FreezeBenchShotClockOptions = {},
): FreezeBenchShotClockResult {
  if (!app?.sim || typeof app.sim.send !== 'function') {
    return { frozen: false, timeS: undefined };
  }
  const timeS = resolveBenchShotTargetTimeS(app, opts);
  app.sim.send({ v: PROTOCOL_VERSION, type: 'setTimeScale', x: 0 });
  if (timeS !== undefined) {
    app.sim.send({ v: PROTOCOL_VERSION, type: 'setTime', timeS });
  }
  return { frozen: true, timeS };
}

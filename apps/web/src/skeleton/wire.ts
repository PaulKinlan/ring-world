// The walking skeleton (task walking-skeleton): the one place that starts the real game
// page with no stand-ins. startApp (app.ts) does the boot: obs hub, the real render and
// sim workers (src/workers/, from @arcward/render and @arcward/sim), snapshots shared or
// copied, @arcward/input. This adds the feature flags around it: each flag in
// `?flags=` that has a file in src/flags/ changes the boot options first, then switches
// its work on once the workers have started.
import { absS, deltaPosS, parseFlags, type RingPos } from '@arcward/core';
import { obs } from '@arcward/obs';
import { type App, type AppOptions, startApp } from '../app.ts';
import { addressFromView } from '../world.ts';
import { allFlags, applyFlagsStaggered, type FeatureFlag, flagsOn } from './flags.ts';

/**
 * The verified 16-pass M1.5 visual stack (decision `2026-12-08-default-m15-visual-stack`).
 * Enabled by default on the game page AND expanded whenever `?flags=render-hifi` is requested.
 * Passing `?flags=no-render-hifi` (or `?flags=-render-hifi`) turns the whole bundle off at once
 * and falls back cleanly to legacy M1 `render-sky` + `render-atmosphere`; any individual pass
 * can also be disabled with `?flags=no-<flag>` or `?flags=-<flag>`.
 */
export const M15_HIFI_VISUAL_FLAGS: readonly string[] = [
  'render-hifi',
  'atmo-hifi',
  'surfaces',
  'render-shadows',
  'render-water',
  'render-reflections',
  'render-trees',
  'render-ground-cover',
  'render-clouds',
  'render-ambient',
  'micro-life',
  'render-waterfalls',
  'overview-skirt',
  'sky-delighters',
  'taa',
  'render-post',
];

const M15_HIFI_VISUAL_SET = new Set<string>(M15_HIFI_VISUAL_FLAGS);

/**
 * Flags every worker gets by default; `?flags=no-<flag>` or `?flags=-<flag>` turns one off,
 * and none of them is written into the link. `render-sky` and `render-atmosphere` stay in
 * the list as automatic M1 fallbacks whenever `atmo-hifi` or `render-hifi` is turned off
 * (`atmo-hifi`'s `configure()` strips them when Hillaire atmosphere is active).
 * Desktop (`high`) gets the full M1.5 stack; mobile and `?q=low` scale down gracefully via
 * each pass's built-in `low`-tier caps and `mobile-quality-tier`'s resolution governor.
 * The debug grid, the skeleton's stand-in for the ground, is not a default:
 * `?flags=debug-grid` still draws it.
 */
export const SKELETON_DEFAULT_FLAGS: readonly string[] = [
  'render-sky',
  'render-atmosphere',
  'render-terrain',
  ...M15_HIFI_VISUAL_FLAGS,
  'ui-onboarding-and-privacy',
  // Phone mode (task mobile-shell, #378): installs only on coarse-pointer devices.
  'mobile-shell',
  // Checks the pointer itself: only phones and tablets (or ?flags=mobile-quality-tier) change.
  'mobile-quality-tier',
  // Phones get around with no flag (task mobile-integration, #476). Touch controls act only
  // on touch input and show only on touch screens; the phone layout only on a coarse
  // pointer with a short side under 500 px. Mouse and keyboard laptops are unchanged.
  'input-touch-and-drag-look',
  'ui-mobile-layout',
];

/** True when `requested` explicitly opts out of `flag` via `no-<flag>` or `-<flag>`. */
export function isFlagDisabled(requested: ReadonlySet<string>, flag: string): boolean {
  return requested.has(`no-${flag}`) || requested.has(`-${flag}`);
}

/**
 * Resolves the default + umbrella-expanded flags for `startSkeleton`:
 * - Starts from `SKELETON_DEFAULT_FLAGS` (with the verified M1.5 visual stack on by default).
 * - `?flags=no-render-hifi` / `-render-hifi` suppresses all `M15_HIFI_VISUAL_FLAGS` at once
 *   (unless `render-hifi` itself is also requested), letting M1 `render-sky` + `render-atmosphere`
 *   step back in cleanly.
 * - `?flags=render-hifi` expands every non-disabled entry in `M15_HIFI_VISUAL_FLAGS` as a true
 *   umbrella preset.
 * - Individual default flags can be disabled via `no-<flag>` or `-<flag>`.
 */
export function resolveSkeletonDefaultFlags(requested: ReadonlySet<string>): string[] {
  const hifiRequested = requested.has('render-hifi');
  const hifiDisabled = !hifiRequested && isFlagDisabled(requested, 'render-hifi');
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (f: string) => {
    if (!seen.has(f)) {
      seen.add(f);
      out.push(f);
    }
  };
  for (const f of SKELETON_DEFAULT_FLAGS) {
    if (hifiDisabled && M15_HIFI_VISUAL_SET.has(f)) continue;
    if (isFlagDisabled(requested, f)) continue;
    add(f);
  }
  if (hifiRequested) {
    for (const f of M15_HIFI_VISUAL_FLAGS) {
      if (isFlagDisabled(requested, f)) continue;
      add(f);
    }
  }
  return out;
}

/** Shown once the first frame is drawn, until the player presses something. */
export const SKELETON_HINT =
  'Click to look around, W A S D walk, F flies (then Space goes up, C goes down and scrolling changes speed). The line at the bottom shows your mode and speed.';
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

export interface SkeletonOptions extends AppOptions {
  /** Where the status line (mode, speed, height, place) goes. Default: the canvas's parent. */
  statusParent?: HTMLElement;
  /**
   * false leaves out the skeleton's own hint and status line, whatever flags are on (bench
   * screenshots want a clear view). Warnings, such as no frame drawn, still show. Default true.
   */
  hud?: boolean;
}

export function startSkeleton(
  opts: SkeletonOptions,
  flags: readonly FeatureFlag[] = allFlags(),
): Skeleton {
  const loc = opts.location ?? globalThis.location;
  const requested = parseFlags(loc.search);
  const defaults = resolveSkeletonDefaultFlags(requested);
  const on = flagsOn([...requested, ...defaults], flags);
  const boot: AppOptions = {
    ...opts,
    workerFlags: [...(opts.workerFlags ?? []), ...defaults],
  };
  const stops: Array<() => void> = [];
  let stopped = false;
  for (const f of on) {
    try {
      const off = f.configure?.(boot);
      if (typeof off === 'function') stops.push(off);
    } catch (e) {
      obs.error(e, { kind: 'flag.configure', flag: f.name });
    }
  }
  const app = startApp(boot);
  if (on.length > 0) obs.event('skeleton.flags', { on: on.map((f) => f.name).join(',') });

  const hideSkeletonHud = opts.hud === false || on.some((f) => f.replacesSkeletonHud);
  const applied = app.started.then((ok) => {
    if (!ok || stopped) return false;
    stops.push(statusMessages(app, opts.message, !hideSkeletonHud));
    if (!hideSkeletonHud) {
      stops.push(statusLine(app, opts.statusParent ?? opts.canvas.parentElement ?? document.body));
    }
    return applyFlagsStaggered(on, app, {
      immediateNames: new Set(defaults),
      isStopped: () => stopped,
      onStop: (off) => stops.push(off),
      // One broken flag must not take the page down with it.
      onError: (e, f) => obs.error(e, { kind: 'flag.apply', flag: f.name }),
    });
  });

  const skeleton: Skeleton = {
    app,
    flags: on,
    applied,
    stop() {
      stopped = true;
      for (const s of stops.splice(0).reverse()) {
        try {
          s();
        } catch (e) {
          obs.error(e, { kind: 'skeleton.stop' });
        }
      }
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
function statusMessages(app: App, el: HTMLElement, showHint = true): () => void {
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
  let stopped = false;
  const timer = setTimeout(() => {
    if (drawn || stopped) return;
    show(NO_FRAME_MESSAGE, 'warning');
    obs.event('skeleton.no-frame', { ms: NO_FRAME_MS });
  }, NO_FRAME_MS);
  void app.firstFrame.then(() => {
    if (stopped) return;
    drawn = true;
    clearTimeout(timer);
    if (el.dataset.kind === 'warning' && el.textContent === NO_FRAME_MESSAGE) el.hidden = true;
    if (showHint) show(SKELETON_HINT, 'info');
  });
  if (showHint) addEventListener('keydown', hideHint, { once: true });
  return () => {
    stopped = true;
    clearTimeout(timer);
    if (showHint) removeEventListener('keydown', hideHint);
  };
}

/** The mode line's text for one `view` message and the speed measured since the last. */
export function statusText(
  mode: 'walk' | 'fly',
  speedMps: number,
  heightM: number,
  place: string,
): string {
  if (mode === 'walk') return `Walking · ${place} · F flies`;
  const speed =
    speedMps >= 1000
      ? `${(speedMps / 1000).toFixed(speedMps >= 1e4 ? 0 : 1)} km/s`
      : `${speedMps.toFixed(0)} m/s`;
  return `Flying ${speed} · height ${heightM.toFixed(1)} m · ${place} · scroll changes speed, F walks`;
}

/** Speed (m/s) between two `view` samples, wrapping shortest distance across the `s = 0` seam. */
export function viewSpeedMps(
  prev: { readonly pos: RingPos; readonly t: number },
  next: { readonly pos: RingPos; readonly t: number },
  circumferenceM?: number,
): number {
  const dtMs = next.t - prev.t;
  if (!(dtMs > 0) || !Number.isFinite(dtMs)) return 0;
  const ds =
    circumferenceM !== undefined && circumferenceM > 0 && Number.isFinite(circumferenceM)
      ? deltaPosS(prev.pos, next.pos, circumferenceM)
      : absS(next.pos) - absS(prev.pos);
  const d = Math.hypot(ds, next.pos.u - prev.pos.u, next.pos.h - prev.pos.h);
  return Number.isFinite(d) ? (d / dtMs) * 1000 : 0;
}

/**
 * A line at the bottom of the page with the mode, speed and place, from sim's `view`
 * messages (twice a second), so pressing F or scrolling visibly does something even on
 * an endless grid that looks the same everywhere.
 */
function statusLine(app: App, parent: HTMLElement): () => void {
  const el = document.createElement('div');
  el.id = 'skeleton-status';
  el.setAttribute('role', 'status');
  el.style.cssText =
    'position:fixed;left:0.75rem;bottom:0.75rem;padding:0.35rem 0.6rem;border-radius:5px;' +
    'font:13px/1.3 system-ui,sans-serif;color:#fff;background:#000a;pointer-events:none;z-index:2';
  parent.append(el);
  let last: { pos: RingPos; t: number } | undefined;
  let speed = 0;
  const off = app.sim?.on('view', (m) => {
    const t = performance.now();
    const cur = { pos: m.pos, t };
    if (last && t > last.t) {
      speed = viewSpeedMps(last, cur, app.spec?.circumferenceM);
    }
    last = cur;
    const a = app.spec ? addressFromView(app.spec, app.address, m) : app.address;
    const place = a.sector
      ? `${a.sector} ${(a.x ?? 0).toFixed(3)}, ${(a.y ?? 0).toFixed(3)} km`
      : '';
    el.textContent = statusText(m.mode, speed, m.pos.h, place);
    el.dataset.mode = m.mode;
  });
  return () => {
    off?.();
    el.remove();
  };
}

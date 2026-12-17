// Render-lifecycle gating & flag partitioning for cold-boot LoAF reduction (#6695).
// Keeps non-essential world/gameplay bridges off frame 0 until `app.firstFrame` paints and
// short-circuits + tears them down immediately on `render.fatal` (`no-adapter` / `device-lost`),
// while keeping diagnostics (`compat-request`, `crash-replay`) and core boot UI intact.
import type { App } from '../app.ts';
import { isSharedWorldPath, resolveWindowPathname } from '../shared-world/pathname.ts';
import { applyFlagsStaggered, type FeatureFlag } from './flag-helpers.ts';

/**
 * Flags that must run and stay alive even after `render.fatal` (`no-adapter` / `device-lost`):
 * - `compat-request`: probes compatibility-mode WebGPU on `render.fatal` and annotates `#aw-gpu-help`.
 * - `crash-replay`: keeps the crash-report download path working on fatal renderer boots.
 */
const RENDER_FATAL_SAFE_FLAGS: ReadonlySet<string> = new Set(['compat-request', 'crash-replay']);

/**
 * Core boot, input, quality, routing, and top-level UI flags allowed to mount before
 * `app.firstFrame` paints. World/gameplay bridges (`fauna`, `underground-caves`, `first-light`,
 * `contextual-hud`, `world-screens`, `ecology`, `weather`, `audio-*`, etc.) defer cleanly until
 * after first paint on real default-worker boots and never run after `render.fatal`.
 */
const PRE_FIRST_PAINT_BOOT_FLAGS: ReadonlySet<string> = new Set([
  'compat-request',
  'crash-replay',
  'ui-onboarding-and-privacy',
  'mobile-shell',
  'mobile-quality-tier',
  'input-touch-and-drag-look',
  'ui-mobile-layout',
  'ui-tool-dock',
  'class-atmosphere',
  'four-tier-quality',
  'internal-pixel-cap',
  'keyboard-lock',
  'app-sector-link-landing',
  'shared-worlds',
  'ring-of-the-day',
]);

interface PartitionedBootFlags {
  readonly fatalSafe: FeatureFlag[];
  readonly corePrePaint: FeatureFlag[];
  readonly postPaintWorld: FeatureFlag[];
}

/** Splits active flags into fatal-safe, pre-first-paint core, and post-first-paint world groups. */
export function partitionBootFlags(flags: readonly FeatureFlag[]): PartitionedBootFlags {
  const fatalSafe: FeatureFlag[] = [];
  const corePrePaint: FeatureFlag[] = [];
  const postPaintWorld: FeatureFlag[] = [];
  for (const flag of flags) {
    if (!flag) continue;
    if (RENDER_FATAL_SAFE_FLAGS.has(flag.name)) {
      fatalSafe.push(flag);
    } else if (PRE_FIRST_PAINT_BOOT_FLAGS.has(flag.name)) {
      corePrePaint.push(flag);
    } else {
      postPaintWorld.push(flag);
    }
  }
  return { fatalSafe, corePrePaint, postPaintWorld };
}

/** Runs and clears a LIFO teardown callback list while isolating individual errors. */
export function runStopList(stops: Array<() => void>, onError?: (err: unknown) => void): void {
  for (const stop of stops.splice(0).reverse()) {
    try {
      stop();
    } catch (err) {
      onError?.(err);
    }
  }
}

type FirstPaintGateResult = 'drawn' | 'fatal' | 'stopped';

export interface RenderLifecycleGate {
  isRenderFatal(): boolean;
  /** Registers a callback invoked immediately on `render.fatal` (or right away if already fatal). */
  onFatal(fn: () => void): () => void;
  /** Resolves `'drawn'` on `app.firstFrame`, `'fatal'` on `render.fatal`, or `'stopped'` on teardown. */
  waitForFirstPaintOrFatal(): Promise<FirstPaintGateResult>;
  /** Detaches listeners and settles any pending waiter with `'stopped'`. */
  stop(): void;
}

/**
 * Watches `app.render`'s `'fatal'` channel alongside `app.firstFrame` and skeleton shutdown.
 * Safe against partial mock `App` objects in unit tests where `app.render` or `app.firstFrame`
 * may be omitted.
 */
export function createRenderLifecycleGate(
  app: Partial<Pick<App, 'render' | 'firstFrame'>>,
  isStopped: () => boolean,
  onFatalTeardown?: () => void,
): RenderLifecycleGate {
  let fatal = false;
  let stopped = false;
  let drawn = false;
  const fatalListeners = new Set<() => void>();
  const waiters = new Set<(res: FirstPaintGateResult) => void>();

  const settleWaiters = (res: FirstPaintGateResult): void => {
    if (waiters.size === 0) return;
    const pending = [...waiters];
    waiters.clear();
    for (const resolve of pending) {
      resolve(res);
    }
  };

  const handleFatal = (): void => {
    if (fatal || stopped) return;
    fatal = true;
    try {
      onFatalTeardown?.();
    } catch {
      // Caller isolates individual teardown errors.
    }
    const listeners = [...fatalListeners];
    fatalListeners.clear();
    for (const fn of listeners) {
      try {
        fn();
      } catch {
        // Isolate fatal listener errors.
      }
    }
    settleWaiters('fatal');
  };

  let offFatal: (() => void) | undefined;
  try {
    if (typeof app.render?.on === 'function') {
      offFatal = app.render.on('fatal', handleFatal);
    }
  } catch {
    offFatal = undefined;
  }

  const firstFrame = app.firstFrame;
  if (typeof firstFrame?.then === 'function') {
    void firstFrame.then(
      () => {
        if (stopped || fatal || isStopped()) return;
        drawn = true;
        settleWaiters('drawn');
      },
      () => {
        // Never leak an unhandled rejection if boot aborts before firstFrame.
      },
    );
  }

  return {
    isRenderFatal(): boolean {
      return fatal;
    },
    onFatal(fn: () => void): () => void {
      if (stopped) return () => {};
      if (fatal) {
        try {
          fn();
        } catch {
          // Isolate fatal listener errors.
        }
        return () => {};
      }
      fatalListeners.add(fn);
      return () => {
        fatalListeners.delete(fn);
      };
    },
    waitForFirstPaintOrFatal(): Promise<FirstPaintGateResult> {
      if (stopped || isStopped()) return Promise.resolve('stopped');
      if (fatal) return Promise.resolve('fatal');
      if (drawn) return Promise.resolve('drawn');
      if (typeof firstFrame?.then !== 'function') return Promise.resolve('drawn');
      return new Promise<FirstPaintGateResult>((resolve) => {
        waiters.add(resolve);
      });
    },
    stop(): void {
      if (stopped) return;
      stopped = true;
      try {
        offFatal?.();
      } catch {
        // Ignore channel unsubscribe errors during teardown.
      }
      offFatal = undefined;
      fatalListeners.clear();
      settleWaiters('stopped');
    },
  };
}

interface BootFlagPhasesOptions {
  readonly flags: readonly FeatureFlag[];
  readonly app: App;
  readonly defaultNames: ReadonlySet<string>;
  readonly gateWorldOnFirstFrame: boolean;
  readonly renderGate: RenderLifecycleGate | null;
  readonly isStopped: () => boolean;
  readonly isWorldStopped: () => boolean;
  readonly pushStop: (fn: () => void) => void;
  readonly pushWorldStop: (fn: () => void) => void;
  readonly onFlagError: (err: unknown, flag: FeatureFlag) => void;
  readonly scheduleSecondary: () => void;
}

/**
 * Applies active feature flags in render-lifecycle phases (`#6695`):
 * 1. `fatalSafe` (`compat-request`, `crash-replay`) always apply, even on `render.fatal`.
 * 2. `corePrePaint` (onboarding chrome, mobile controls, routing) apply before first paint.
 * 3. `postPaintWorld` (`fauna`, `underground-caves`, `first-light`, `contextual-hud`, etc.) and
 *    secondary boot attachments defer past `app.firstFrame` on real default-worker boots and
 *    short-circuit cleanly on `render.fatal` (`no-adapter` / `device-lost`).
 */
export async function applyBootFlagPhases(opts: BootFlagPhasesOptions): Promise<boolean> {
  const { fatalSafe, corePrePaint, postPaintWorld } = partitionBootFlags(opts.flags);
  const fatalOk =
    fatalSafe.length > 0
      ? await applyFlagsStaggered(fatalSafe, opts.app, {
          immediateNames: RENDER_FATAL_SAFE_FLAGS,
          sliceBudgetMs: 4,
          isStopped: opts.isStopped,
          onStop: opts.pushStop,
          onError: opts.onFlagError,
        })
      : true;
  if (opts.isStopped()) return false;

  const coreOk =
    corePrePaint.length > 0
      ? await applyFlagsStaggered(corePrePaint, opts.app, {
          immediateNames: opts.defaultNames,
          sliceBudgetMs: 4,
          isStopped: opts.isStopped,
          onStop: opts.pushStop,
          onError: opts.onFlagError,
        })
      : true;
  if (opts.isStopped()) return false;

  let appliedResult = fatalOk && coreOk;
  if (opts.gateWorldOnFirstFrame) {
    void opts.renderGate?.waitForFirstPaintOrFatal().then((outcome) => {
      if (outcome !== 'drawn' || opts.isWorldStopped()) return;
      if (postPaintWorld.length > 0) {
        void applyFlagsStaggered(postPaintWorld, opts.app, {
          // Start loading the shared visibility control at first paint, not after
          // one potentially stalled frame per preceding world flag (#7137).
          immediateNames: isSharedWorldPath(resolveWindowPathname())
            ? new Set(['live-presence'])
            : new Set(),
          maxSyncOptIn: 0,
          sliceSize: 1,
          sliceBudgetMs: 4,
          isStopped: opts.isWorldStopped,
          onStop: opts.pushWorldStop,
          onError: opts.onFlagError,
        });
      }
      opts.scheduleSecondary();
    });
  } else {
    if (postPaintWorld.length > 0 && !opts.isWorldStopped()) {
      const worldOk = await applyFlagsStaggered(postPaintWorld, opts.app, {
        immediateNames: opts.defaultNames,
        sliceBudgetMs: 4,
        isStopped: opts.isWorldStopped,
        onStop: opts.pushWorldStop,
        onError: opts.onFlagError,
      });
      appliedResult = appliedResult && (worldOk || opts.renderGate?.isRenderFatal() === true);
    }
    opts.scheduleSecondary();
  }
  return appliedResult;
}

interface SkeletonStatusMessagesOptions {
  readonly app: Pick<App, 'firstFrame'>;
  readonly el: HTMLElement;
  readonly showHint: boolean;
  readonly renderGate: RenderLifecycleGate | null;
  readonly hint: string;
  readonly noFrameMs: number;
  readonly noFrameMessage: string;
  readonly onNoFrame?: () => void;
}

/**
 * Never a silent black screen: shows `hint` once `firstFrame` paints, or `noFrameMessage` if
 * no frame arrives within `noFrameMs`. Clears the `noFrameMs` timer immediately on `render.fatal`
 * (`#6695`) and leaves existing boot errors alone.
 */
export function attachSkeletonStatusMessages(opts: SkeletonStatusMessagesOptions): () => void {
  const { app, el, showHint, renderGate } = opts;
  if (!el) return () => {};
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
    show(opts.noFrameMessage, 'warning');
    opts.onNoFrame?.();
  }, opts.noFrameMs);
  (timer as { unref?: () => void }).unref?.();
  const offFatal = renderGate?.onFatal(() => {
    drawn = true;
    clearTimeout(timer);
  });
  void app.firstFrame
    .then(() => {
      if (stopped) return;
      drawn = true;
      clearTimeout(timer);
      if (el.dataset.kind === 'warning' && el.textContent === opts.noFrameMessage) el.hidden = true;
      if (showHint) show(opts.hint, 'info');
    })
    .catch(() => {
      // Never leak an unhandled rejection if boot aborts before the first frame.
    });
  if (showHint && typeof addEventListener === 'function') {
    addEventListener('keydown', hideHint, { once: true });
  }
  return () => {
    stopped = true;
    offFatal?.();
    clearTimeout(timer);
    if (showHint && typeof removeEventListener === 'function') {
      removeEventListener('keydown', hideHint);
    }
  };
}

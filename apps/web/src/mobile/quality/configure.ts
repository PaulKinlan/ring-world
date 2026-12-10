// Pre-boot configuration for `mobile-quality-tier` (split from `tier.ts` so the runtime
// resolution governor stays behind a lazy `import()` in `flags/mobile-quality-tier.ts`, Refs #4765).
import { obs } from '@arcward/obs';
import type { AppOptions, WorkerFactory } from '../../app.ts';
import { defaultWorkers } from '../../app.ts';
import { normaliseDpr, startQuality } from '../../quality.ts';
import {
  browserInfo,
  classifyFatal,
  showUnsupported,
  type UnsupportedReason,
} from './unsupported.ts';

export interface TierEnv {
  /** `matchMedia('(pointer: coarse)')`. */
  readonly coarsePointer: boolean;
  /** `?flags=mobile-quality-tier` in the link: on for any device. */
  readonly forced: boolean;
  /** `?scale=fixed`: the governor stays off (benchmarks). */
  readonly fixedScale: boolean;
  readonly hasWebGPU: boolean;
  readonly search: string;
  /** The link that was opened, shown on the unsupported screen. */
  readonly href: string;
  readonly userAgent: string;
  readonly doc: Document;
  /** The real `devicePixelRatio`. */
  dpr(): number;
  now(): number;
  /** Runs `fn` after the current task (default queueMicrotask): obs is live by then. */
  later?(fn: () => void): void;
}

export interface TierState {
  readonly env: TierEnv;
  /** The options object startApp was given; `dpr` on it is the governor's lever. */
  readonly boot: AppOptions;
  unsupported?: UnsupportedReason;
  /** Tears down worker listeners, cancels pending no-WebGPU reporting, and removes any unsupported overlay. */
  dispose(): void;
}

export function tierOwnProp<T = unknown>(obj: unknown, key: string): T | undefined {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return undefined;
  return Object.hasOwn(obj, key) ? ((obj as Record<string, unknown>)[key] as T) : undefined;
}

export function safeTierObsEvent(name: string, fields: Record<string, unknown>): void {
  try {
    obs.event(name, fields);
  } catch {
    // Isolate telemetry failures.
  }
}

/** Reads the environment from the browser. */
export function browserTierEnv(
  search: string,
  flags: ReadonlySet<string>,
  opts: AppOptions,
): TierEnv {
  const safeSearch = typeof search === 'string' ? search : '';
  const safeOpts: Partial<AppOptions> =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const scale = new URLSearchParams(safeSearch).get('scale');
  const nav = globalThis.navigator as Navigator | undefined;
  let coarsePointer = false;
  try {
    coarsePointer = globalThis.matchMedia?.('(pointer: coarse)')?.matches === true;
  } catch {
    coarsePointer = false;
  }
  return {
    coarsePointer,
    forced: flags instanceof Set ? flags.has('mobile-quality-tier') : false,
    fixedScale: scale === 'fixed',
    hasWebGPU: safeOpts.hasWebGPU ?? (nav !== undefined && 'gpu' in nav),
    search: safeSearch,
    href: globalThis.location?.href ?? '',
    userAgent: nav?.userAgent ?? '',
    doc: document,
    dpr: () => normaliseDpr(globalThis.devicePixelRatio),
    now: () => performance.now(),
  };
}

/**
 * Before boot. Returns undefined (and changes nothing) on a fine-pointer device without the
 * flag. Otherwise picks the start quality, watches the render worker for a fatal GPU failure,
 * and shows the unsupported screen when there is no WebGPU at all.
 */
export function configureTier(boot: AppOptions, env: TierEnv): TierState | undefined {
  if (!env.coarsePointer && !env.forced) return undefined;
  let disposed = false;
  let removeUnsupported: (() => void) | undefined;
  const workerOff: Array<() => void> = [];
  const origWorkers = boot.workers;
  const inner: WorkerFactory = origWorkers ?? defaultWorkers;
  const wrappedWorkers: WorkerFactory = (kind, index) => {
    const w = inner(kind, index);
    if (kind === 'render' && !disposed) {
      const onMessage = (ev: MessageEvent) => {
        const m = ev?.data;
        if (!m || typeof m !== 'object' || Array.isArray(m)) return;
        const type = tierOwnProp(m, 'type');
        const rawReason = tierOwnProp(m, 'reason');
        if (type !== 'fatal' || typeof rawReason !== 'string') return;
        const reason = classifyFatal(rawReason);
        if (reason) unsupported(reason, rawReason);
      };
      try {
        w.addEventListener('message', onMessage);
        workerOff.push(() => w.removeEventListener('message', onMessage));
      } catch {
        // Isolate non-standard worker mocks.
      }
    }
    return w;
  };
  const state: TierState = {
    env,
    boot,
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const off of workerOff.splice(0)) {
        try {
          off();
        } catch {
          // Isolate teardown errors so all worker listeners & overlays clean up.
        }
      }
      if (boot.workers === wrappedWorkers) {
        if (origWorkers !== undefined) boot.workers = origWorkers;
        else delete boot.workers;
      }
      const remove = removeUnsupported;
      removeUnsupported = undefined;
      if (remove) {
        try {
          remove();
        } catch {
          // Isolate overlay removal errors on teardown.
        }
      }
    },
  };
  const start = startQuality(env.search, env, boot.quality);
  if (start.reason === 'coarse-pointer') boot.quality = start.quality;

  const unsupported = (reason: UnsupportedReason, detail?: string): void => {
    if (disposed || state.unsupported) return;
    state.unsupported = reason;
    removeUnsupported = showUnsupported(env.doc, {
      reason,
      href: env.href,
      browser: browserInfo(env.userAgent),
    });
    safeTierObsEvent('quality.unsupported', detail ? { reason, detail } : { reason });
  };

  boot.workers = wrappedWorkers;

  // startApp runs synchronously after this and starts the obs hub first; report after it.
  (env.later ?? queueMicrotask)(() => {
    if (disposed) return;
    safeTierObsEvent('quality.start', {
      quality: boot.quality ?? start.quality,
      reason: start.reason,
      coarse: env.coarsePointer,
      dpr: env.dpr(),
    });
    if (!env.hasWebGPU) unsupported('no-webgpu');
  });
  return state;
}

/** The median of a list of frame intervals: the display's refresh interval, ms. */
export function refreshFromIntervals(intervals: readonly number[]): number | undefined {
  if (!Array.isArray(intervals)) return undefined;
  const xs = intervals
    .filter((x) => typeof x === 'number' && Number.isFinite(x) && x > 2 && x < 100)
    .sort((a, b) => a - b);
  if (xs.length < 5) return undefined;
  return xs[Math.floor(xs.length / 2)];
}

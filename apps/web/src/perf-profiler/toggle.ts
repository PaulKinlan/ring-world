// Lazy coordinator for the corner FPS & expandable GPU profiler HUD (#4604).
// Zero runtime, DOM, or `boot.ts` import cost until enabled via Core Options,
// `Alt+Shift+O`, or legacy `?flags=perf-profiler`.
import { obs } from '@arcward/obs';
import type { App } from '../app.ts';
import { hasOpenModalDialog, isCleanViewActive, isEditableKeyTarget } from '../keyboard-guards.ts';
import type { AttachPerfProfilerOptions, PerfProfilerController } from './boot.ts';
import { PERF_PROFILER_FLAG, PERF_PROFILER_HOTKEY_CODE } from './model.ts';

export type PerfProfilerSource = 'option' | 'hotkey' | 'flag';

/**
 * DOM event dispatched on `document` whenever the corner FPS counter becomes visible or hidden
 * (`detail: { active, source, flag }`). Mirrors `@arcward/ui` `OPTIONS_PERF_HUD_EVENT` (kept as a
 * literal so this eager module never imports `@arcward/ui` at runtime; equality is unit-tested).
 * The core Options chip and the Options Drawer listen so every control shows the same state (#4741).
 */
export const PERF_HUD_CHANGE_EVENT = 'arcward:perf-hud-change';

export interface PerfHudChangeDetail {
  readonly active: boolean;
  readonly source: PerfProfilerSource;
  readonly flag: typeof PERF_PROFILER_FLAG;
}

type EventDoc = Pick<Document, 'dispatchEvent'>;

export type PerfProfilerBootModule = {
  readonly attachPerfProfiler: (
    app: App,
    opts?: AttachPerfProfilerOptions,
  ) => PerfProfilerController;
};

export interface PerfProfilerToggleOptions extends AttachPerfProfilerOptions {
  readonly loadBoot?: () => Promise<PerfProfilerBootModule>;
}

interface AppPerfHudState {
  readonly sources: Set<PerfProfilerSource>;
  ctrl?: PerfProfilerController;
  loading?: Promise<void>;
  pendingOpen: boolean;
  epoch: number;
  doc?: EventDoc;
}

const appStates = new WeakMap<object, AppPerfHudState>();
const defaultLoadBoot = (): Promise<PerfProfilerBootModule> => import('./boot.ts');

function getOrCreateState(app: App): AppPerfHudState {
  let state = appStates.get(app as unknown as object);
  if (!state) {
    state = {
      sources: new Set<PerfProfilerSource>(),
      pendingOpen: false,
      epoch: 0,
    };
    appStates.set(app as unknown as object, state);
  }
  return state;
}

function emitPerfHudChange(state: AppPerfHudState, active: boolean, source: PerfProfilerSource) {
  const doc = state.doc ?? (typeof document !== 'undefined' ? (document as EventDoc) : undefined);
  if (!doc || typeof doc.dispatchEvent !== 'function' || typeof CustomEvent !== 'function') {
    return;
  }
  try {
    const detail: PerfHudChangeDetail = { active, source, flag: PERF_PROFILER_FLAG };
    doc.dispatchEvent(new CustomEvent(PERF_HUD_CHANGE_EVENT, { detail }));
  } catch {
    // Listener errors must never break the toggle path.
  }
}

/** Unmounts the controller and drops every source; returns `true` if anything was active. */
function clearAllSources(state: AppPerfHudState): boolean {
  const wasActive = state.sources.size > 0;
  state.sources.clear();
  state.epoch += 1;
  state.loading = undefined;
  state.pendingOpen = false;
  state.ctrl?.stop();
  state.ctrl = undefined;
  return wasActive;
}

/** Guards `Alt+Shift+O` against IME (`isComposing`/`keyCode === 229`), repeats, wrong modifiers, editable targets/composedPath/activeElement, open modals (`dialog[open]`/`[aria-modal="true"]:not([hidden])`), and Clean View (`html.aw-clean`/`.aw-ui.aw-clean`). */
export function shouldIgnorePerfProfilerHotkey(ev: KeyboardEvent, doc: Document): boolean {
  if (!ev || ev.defaultPrevented || ev.repeat || ev.isComposing || ev.keyCode === 229) return true;
  if (!ev.altKey || !ev.shiftKey || ev.ctrlKey || ev.metaKey) return true;
  if (ev.code !== PERF_PROFILER_HOTKEY_CODE) return true;
  if (hasOpenModalDialog(doc) || isEditableKeyTarget(ev, doc)) return true;
  if (isCleanViewActive(doc)) return true;
  return false;
}

/** Returns `true` when the profiler runtime controller is currently mounted for `app`. */
export function isPerfProfilerMounted(app: App): boolean {
  return Boolean(appStates.get(app as unknown as object)?.ctrl);
}

/** Returns `true` while any source (option, hotkey, or flag) keeps the FPS counter on for `app`. */
export function isPerfProfilerActive(app: App): boolean {
  return (appStates.get(app as unknown as object)?.sources.size ?? 0) > 0;
}

/**
 * Silent teardown for app shutdown: unmounts and clears every source without dispatching
 * `PERF_HUD_CHANGE_EVENT`, so stopping the app never rewrites the player's saved FPS choice.
 */
export function disposePerfProfiler(app: App): void {
  if (!app || typeof app !== 'object') return;
  const state = appStates.get(app as unknown as object);
  if (state) clearAllSources(state);
}

/**
 * Enables or disables one activation source (`'option'`, `'hotkey'`, `'flag'`) for `app`'s
 * corner FPS / GPU profiler HUD. Dynamically loads `./boot.ts` only on transition to active and
 * deduplicates multiple sources onto a single controller.
 *
 * Off semantics (#4741):
 * - Turning off a persistent user source (`'option'` = core Options chip, `'flag'` = Options
 *   Drawer / `?flags=perf-profiler`) that is currently active is an explicit "hide the FPS
 *   counter": every source is cleared, the HUD unmounts, and a `PERF_HUD_CHANGE_EVENT` lets the
 *   other controls mirror the new state.
 * - Turning off a source that is not active is a no-op, so boot-time / unrelated Options commits
 *   (which re-apply `showPerfHud: false`) never kill an `Alt+Shift+O` session or Drawer HUD.
 */
export function setPerfProfilerSource(
  app: App,
  source: PerfProfilerSource,
  enabled: boolean,
  opts: PerfProfilerToggleOptions = {},
): void {
  if (!app || typeof app !== 'object') return;
  const state = enabled ? getOrCreateState(app) : appStates.get(app as unknown as object);
  if (!state) return;
  if (opts.doc) state.doc = opts.doc;

  if (!enabled) {
    if (!state.sources.has(source)) return;
    if (source === 'hotkey') {
      state.sources.delete(source);
      if (state.sources.size === 0) {
        clearAllSources(state);
        emitPerfHudChange(state, false, source);
      }
      return;
    }
    if (clearAllSources(state)) emitPerfHudChange(state, false, source);
    return;
  }

  const wasActive = state.sources.size > 0;
  state.sources.add(source);
  if (!wasActive) emitPerfHudChange(state, true, source);
  if (opts.defaultOpen) {
    state.pendingOpen = true;
  }

  if (state.ctrl) {
    if (state.pendingOpen) {
      state.ctrl.setOpen(true);
      state.pendingOpen = false;
    }
    return;
  }

  if (state.loading) return;

  const { loadBoot = defaultLoadBoot, ...attachOpts } = opts;
  const epoch = state.epoch;
  let bootPromise: Promise<PerfProfilerBootModule>;
  try {
    bootPromise = Promise.resolve(loadBoot());
  } catch (err: unknown) {
    if (state.epoch === epoch && state.sources.size > 0) {
      state.sources.delete(source);
      obs.error(err, { kind: 'flag.apply', flag: PERF_PROFILER_FLAG });
    }
    return;
  }
  state.loading = bootPromise
    .then(({ attachPerfProfiler }) => {
      if (state.epoch !== epoch) return;
      state.loading = undefined;
      if (state.sources.size === 0) return;
      const openNow = state.pendingOpen;
      state.pendingOpen = false;
      state.ctrl = attachPerfProfiler(app, { ...attachOpts, defaultOpen: openNow });
    })
    .catch((err: unknown) => {
      if (state.epoch !== epoch) return;
      state.loading = undefined;
      if (state.sources.size > 0) {
        state.sources.delete(source);
        obs.error(err, { kind: 'flag.apply', flag: PERF_PROFILER_FLAG });
      }
    });
}

/**
 * Registers a tiny capture-phase `Alt+Shift+O` listener while the profiler is not yet loaded,
 * lazily importing `./boot.ts` and opening the card only when pressed cleanly outside modals,
 * editable fields, IME composition, and Clean View. Once mounted, `boot.ts` handles toggles.
 */
export function attachPerfProfilerColdHotkey(
  app: App,
  opts: {
    readonly doc?: Document;
    readonly win?: Window;
    readonly loadBoot?: () => Promise<PerfProfilerBootModule>;
  } = {},
): () => void {
  const doc = opts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = opts.win ?? (typeof window !== 'undefined' ? window : undefined);
  if (!doc || !win || typeof win.addEventListener !== 'function') {
    return () => {};
  }

  let stopped = false;
  const onKeyDown = (ev: Event) => {
    if (stopped || isPerfProfilerMounted(app)) return;
    const ke = ev as KeyboardEvent;
    if (shouldIgnorePerfProfilerHotkey(ke, doc)) return;
    ke.preventDefault?.();
    setPerfProfilerSource(app, 'hotkey', true, {
      defaultOpen: true,
      doc,
      win,
      loadBoot: opts.loadBoot,
    });
  };

  try {
    win.addEventListener('keydown', onKeyDown, true);
  } catch {
    return () => {};
  }

  return () => {
    if (stopped) return;
    stopped = true;
    try {
      win.removeEventListener?.('keydown', onKeyDown, true);
    } catch {
      // Ignore teardown errors on detached windows.
    }
  };
}

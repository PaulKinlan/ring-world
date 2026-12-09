import type { RingSpec } from '@arcward/core';
import { createLightSample } from '@arcward/light';
import { obs } from '@arcward/obs';
import type { App, AppRingUpdate, AppViewSnapshot } from '../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import {
  loadSundialPrefs,
  resolveSundialSpec,
  type SundialPresetId,
  sampleShadowSundial,
  saveSundialPrefs,
} from './sundial.ts';
import { createShadowSundialUi, type ShadowSundialUiHandle } from './ui.ts';

export const SHADOW_SUNDIAL_FLAG = 'shadow-sundial';

function hasCleanModeActive(doc: Document | null | undefined): boolean {
  if (!doc) return false;
  try {
    if (doc.documentElement?.classList?.contains('aw-clean')) return true;
  } catch {
    // Ignore non-standard document mocks.
  }
  if (typeof doc.querySelector === 'function') {
    try {
      if (doc.querySelector('.aw-ui.aw-clean') != null) return true;
    } catch {
      // Fall through cleanly if querySelector throws.
    }
  }
  return false;
}

function isModalBlocked(doc: Document | null | undefined): boolean {
  if (!doc) return false;
  if (hasOpenModalDialog(doc)) return true;
  if (typeof doc.querySelector === 'function') {
    try {
      return doc.querySelector('[aria-modal="true"]:not([hidden])') != null;
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * Collision-free hotkey guard for `Alt+Shift+U` (`KeyU` belongs to sky-arch beacons;
 * `Shift+U` belongs to system-space star chart). Protects IME, Shadow DOM, modals, and `.aw-clean`.
 */
export function shouldIgnoreShadowSundialHotkey(
  e: Pick<
    KeyboardEvent,
    | 'defaultPrevented'
    | 'repeat'
    | 'isComposing'
    | 'keyCode'
    | 'altKey'
    | 'shiftKey'
    | 'ctrlKey'
    | 'metaKey'
    | 'code'
    | 'target'
  > & { composedPath?: () => readonly EventTarget[] },
  doc: Document | null | undefined = typeof document !== 'undefined' ? document : undefined,
): boolean {
  if (e.defaultPrevented || e.repeat) return true;
  if (e.isComposing || e.keyCode === 229) return true;
  if (!e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey || e.code !== 'KeyU') return true;
  if (hasCleanModeActive(doc) || isModalBlocked(doc)) return true;

  let pathTarget: EventTarget | null | undefined;
  if (typeof e.composedPath === 'function') {
    try {
      pathTarget = e.composedPath()[0];
    } catch {
      pathTarget = undefined;
    }
  }
  if (isEditableKeyTarget(pathTarget ?? e.target)) return true;
  if (doc && isEditableKeyTarget((doc as { activeElement?: EventTarget | null }).activeElement)) {
    return true;
  }
  return false;
}

export interface AttachShadowSundialOptions {
  readonly doc?: Document;
  readonly win?: Window & typeof globalThis;
  readonly storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
  readonly initialVisible?: boolean;
  readonly raf?: (cb: FrameRequestCallback) => number;
  readonly cancelRaf?: (id: number) => void;
}

export interface ShadowSundialHandle {
  readonly ui: ShadowSundialUiHandle;
  toggle(visible?: boolean): void;
  setPreset(presetId: SundialPresetId): void;
  setScrubOffsetS(offsetS: number): void;
  refresh(): void;
  stop(): void;
}

function isBenchShotSearch(win: Pick<Window, 'location'> | undefined): boolean {
  try {
    return new URLSearchParams(win?.location?.search ?? '').get('benchShot') === '1';
  } catch {
    return false;
  }
}

export function attachShadowSundial(
  app: App,
  opts: AttachShadowSundialOptions = {},
): ShadowSundialHandle {
  const doc = opts.doc ?? globalThis.document;
  const win = opts.win ?? globalThis.window;
  const rafFn =
    opts.raf ??
    (typeof win?.requestAnimationFrame === 'function'
      ? win.requestAnimationFrame.bind(win)
      : undefined);
  const cancelRafFn =
    opts.cancelRaf ??
    (typeof win?.cancelAnimationFrame === 'function'
      ? win.cancelAnimationFrame.bind(win)
      : undefined);

  let stopped = false;
  let activeSpec: RingSpec | undefined = app.spec;
  let latestView: AppViewSnapshot = app.readCurrentView?.() ?? {
    pos: { ts0: 0, s: 0, u: 0, h: 12 },
    look: [0, 0],
    timeS: 0,
    mode: 'fly',
  };

  const initialPrefs = loadSundialPrefs(opts.storage);
  let presetId: SundialPresetId = initialPrefs.presetId;
  let scrubOffsetS: number = initialPrefs.scrubOffsetS;
  let rafId: number | undefined;
  const lightOut = createLightSample();

  const ui = createShadowSundialUi({
    doc,
    onSelectPreset(nextPreset) {
      setPreset(nextPreset);
    },
    onScrubStep(step) {
      if (step === 'reset') {
        setScrubOffsetS(0);
        return;
      }
      const spec = resolveSundialSpec(presetId, activeSpec);
      const dayLen =
        spec.light.kind === 'squares'
          ? spec.light.plates.periodS / Math.max(1, spec.light.plates.count)
          : spec.light.kind === 'orbital'
            ? spec.light.orbit.dayLengthS
            : spec.light.artificial.dayLengthS;
      setScrubOffsetS(scrubOffsetS + step * Math.max(60, dayLen));
    },
    onRequestClose() {
      toggle(false);
    },
  });

  function refresh(): void {
    if (stopped) return;
    const live = app.readLiveView?.();
    if (live) {
      latestView = {
        pos: live.pos,
        look: live.look,
        timeS: latestView.timeS,
        mode: latestView.mode,
      };
    } else {
      const cur = app.readCurrentView?.();
      if (cur) latestView = cur;
    }

    const sample = sampleShadowSundial(
      {
        spec: activeSpec,
        pos: latestView.pos,
        timeS: latestView.timeS,
        scrubOffsetS,
        presetId,
      },
      lightOut,
    );
    ui.update(sample);
  }

  function scheduleLoop(): void {
    if (stopped || !ui.isVisible() || !rafFn || rafId !== undefined) return;
    const step = () => {
      rafId = undefined;
      if (stopped || !ui.isVisible()) return;
      refresh();
      scheduleLoop();
    };
    rafId = rafFn(step);
  }

  function cancelLoop(): void {
    if (rafId !== undefined && cancelRafFn) {
      cancelRafFn(rafId);
    }
    rafId = undefined;
  }

  function setPreset(nextPreset: SundialPresetId): void {
    if (stopped) return;
    presetId = nextPreset;
    saveSundialPrefs({ presetId, scrubOffsetS }, opts.storage);
    obs.event('shadow_sundial.preset', { presetId });
    refresh();
  }

  function setScrubOffsetS(nextOffsetS: number): void {
    if (stopped) return;
    scrubOffsetS = Number.isFinite(nextOffsetS) ? nextOffsetS : 0;
    saveSundialPrefs({ presetId, scrubOffsetS }, opts.storage);
    refresh();
  }

  function toggle(visible?: boolean): void {
    if (stopped) return;
    const next = visible ?? !ui.isVisible();
    ui.setVisible(next);
    obs.event('shadow_sundial.toggle', { visible: next });
    if (next) {
      refresh();
      scheduleLoop();
    } else {
      cancelLoop();
    }
  }

  const unsubs: Array<() => void> = [];
  if (app.sim) {
    unsubs.push(
      app.sim.on('view', (msg) => {
        if (stopped) return;
        latestView = { pos: msg.pos, look: msg.look, timeS: msg.timeS, mode: msg.mode };
        if (ui.isVisible() && rafId === undefined) refresh();
      }),
    );
  }

  if (typeof app.onRingChange === 'function') {
    unsubs.push(
      app.onRingChange((next: AppRingUpdate) => {
        if (stopped) return;
        activeSpec = next.spec;
        if (ui.isVisible()) refresh();
      }),
    );
  }

  const onWindowKeyDown = (e: KeyboardEvent) => {
    if (stopped) return;
    if (e.code === 'Escape' && ui.isVisible()) {
      if (hasCleanModeActive(doc) || isModalBlocked(doc)) return;
      toggle(false);
      return;
    }
    if (shouldIgnoreShadowSundialHotkey(e, doc)) return;
    e.preventDefault();
    toggle();
  };

  if (win && typeof win.addEventListener === 'function') {
    win.addEventListener('keydown', onWindowKeyDown);
    unsubs.push(() => win.removeEventListener('keydown', onWindowKeyDown));
  }

  const startOpen = opts.initialVisible ?? !isBenchShotSearch(win);
  if (startOpen) {
    ui.setVisible(true);
    refresh();
    scheduleLoop();
  }

  function stop(): void {
    if (stopped) return;
    stopped = true;
    cancelLoop();
    while (unsubs.length > 0) {
      unsubs.pop()?.();
    }
    ui.destroy();
  }

  return {
    ui,
    toggle,
    setPreset,
    setScrubOffsetS,
    refresh,
    stop,
  };
}

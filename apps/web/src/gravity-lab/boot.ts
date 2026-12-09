import type { CraftTelemetry, RingSpec } from '@arcward/core';
import { dsqrt } from '@arcward/detmath';
import { obs } from '@arcward/obs';
import type { App, AppRingUpdate, AppViewSnapshot } from '../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import {
  type GravityPresetId,
  loadGravityLabPrefs,
  resolveGravityPreset,
  sampleGravityLab,
  saveGravityLabPrefs,
} from './centrifuge.ts';
import { createGravityLabUi, type GravityLabUiHandle } from './ui.ts';

export const GRAVITY_LAB_FLAG = 'gravity-lab';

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
 * Collision-free hotkey guard for `Alt+Shift+Y` (`KeyY` belongs to physical artifacts;
 * `Shift+Y` belongs to sky-patrol). Protects IME, Shadow DOM, editable targets, modals, `.aw-clean`.
 */
export function shouldIgnoreGravityLabHotkey(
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
  if (!e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey || e.code !== 'KeyY') return true;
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

export interface AttachGravityLabOptions {
  readonly doc?: Document;
  readonly win?: Window & typeof globalThis;
  readonly storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
  readonly initialVisible?: boolean;
  readonly raf?: (cb: FrameRequestCallback) => number;
  readonly cancelRaf?: (id: number) => void;
}

export interface GravityLabHandle {
  readonly ui: GravityLabUiHandle;
  toggle(visible?: boolean): void;
  setPreset(presetId: GravityPresetId): void;
  setOffsetFraction(fractionOfSpin: number): void;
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

export function attachGravityLab(app: App, opts: AttachGravityLabOptions = {}): GravityLabHandle {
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
  let latestCraft: CraftTelemetry | null = null;
  let latestView: AppViewSnapshot = app.readCurrentView?.() ?? {
    pos: { ts0: 0, s: 0, u: 0, h: 12 },
    look: [0, 0],
    timeS: 0,
    mode: 'fly',
  };

  const initialPrefs = loadGravityLabPrefs(opts.storage);
  let presetId: GravityPresetId = initialPrefs.presetId;
  let spinwardOffsetMps: number = initialPrefs.spinwardOffsetMps;
  let rafId: number | undefined;

  function computeSpinMps(): number {
    const shape = resolveGravityPreset(presetId, activeSpec);
    const gMs2 = shape.gravityG * 9.80665;
    return dsqrt(Math.max(1, gMs2 * shape.radiusM));
  }

  const ui = createGravityLabUi({
    doc,
    onSelectPreset(nextPreset) {
      setPreset(nextPreset);
    },
    onChangeOffsetFraction(fraction) {
      setOffsetFraction(fraction);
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

    const sample = sampleGravityLab({
      spec: activeSpec,
      pos: latestView.pos,
      craft: latestCraft,
      presetId,
      spinwardOffsetMps,
    });
    const frac = sample.spinVelocityMps > 0 ? spinwardOffsetMps / sample.spinVelocityMps : 0;
    ui.update(sample, frac);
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

  function setPreset(nextPreset: GravityPresetId): void {
    if (stopped) return;
    presetId = nextPreset;
    saveGravityLabPrefs({ presetId, spinwardOffsetMps }, opts.storage);
    obs.event('gravity_lab.preset', { presetId });
    refresh();
  }

  function setOffsetFraction(fractionOfSpin: number): void {
    if (stopped) return;
    const clampedFrac = Number.isFinite(fractionOfSpin)
      ? Math.max(-1.5, Math.min(1.5, fractionOfSpin))
      : 0;
    spinwardOffsetMps = clampedFrac * computeSpinMps();
    saveGravityLabPrefs({ presetId, spinwardOffsetMps }, opts.storage);
    refresh();
  }

  function toggle(visible?: boolean): void {
    if (stopped) return;
    const next = visible ?? !ui.isVisible();
    ui.setVisible(next);
    obs.event('gravity_lab.toggle', { visible: next });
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
    unsubs.push(
      app.sim.on('craft', (msg) => {
        if (stopped) return;
        latestCraft = msg;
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
    if (shouldIgnoreGravityLabHotkey(e, doc)) return;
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
    setOffsetFraction,
    refresh,
    stop,
  };
}

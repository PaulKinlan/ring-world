import type { CraftTelemetry, RingPos, RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { App, AppRingUpdate, AppViewSnapshot } from '../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import {
  computeFlightDeckTelemetry,
  type FlightDeckProfile,
  profileFromCraftTier,
  stepBoostCharge01,
} from './telemetry.ts';
import { createFlightDeckUi, type FlightDeckUiHandle } from './ui.ts';

export const FLIGHT_DECK_FLAG = 'flight-deck';

function hasCleanModeActive(doc: Document | null | undefined): boolean {
  if (!doc) return false;
  try {
    if (doc.documentElement?.classList?.contains('aw-clean')) return true;
    if (doc.body?.classList?.contains('aw-clean')) return true;
  } catch {
    // Ignore non-standard document mocks.
  }
  if (typeof doc.querySelector === 'function') {
    try {
      if (doc.querySelector('.aw-ui.aw-clean') != null) return true;
      if (doc.querySelector('.aw-clean') != null) return true;
    } catch {
      // Fall through if querySelector throws on custom/mocked documents.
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
 * Collision-free hotkey guard for `Alt+Shift+F` (plain `F` toggles sim fly mode;
 * `Shift+F` opens Flag Hub). Protects IME composition, Shadow DOM targets, inputs,
 * open modals, and `.aw-clean` screenshot/clean mode.
 */
export function shouldIgnoreFlightDeckHotkey(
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
  if (!e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey || e.code !== 'KeyF') return true;
  if (hasCleanModeActive(doc)) return true;
  if (isModalBlocked(doc)) return true;

  if (typeof e.composedPath === 'function') {
    try {
      const path = e.composedPath();
      if (Array.isArray(path)) {
        for (let i = 0; i < path.length; i++) {
          if (isEditableKeyTarget(path[i])) return true;
        }
      }
    } catch {
      // Ignore synthetic composedPath failures.
    }
  }
  if (isEditableKeyTarget(e.target)) return true;
  if (doc && isEditableKeyTarget((doc as { activeElement?: EventTarget | null }).activeElement)) {
    return true;
  }
  return false;
}

export interface AttachFlightDeckOptions {
  readonly doc?: Document;
  readonly win?: Window & typeof globalThis;
  readonly initialVisible?: boolean;
  readonly raf?: (cb: FrameRequestCallback) => number;
  readonly cancelRaf?: (id: number) => void;
}

export interface FlightDeckHandle {
  readonly ui: FlightDeckUiHandle;
  toggle(visible?: boolean): void;
  setProfile(profile: FlightDeckProfile): void;
  refresh(dtS?: number): void;
  stop(): void;
}

const DEFAULT_FALLBACK_SPEC: RingSpec = {
  gen: 'default',
  name: 'ring',
  seed: 1n,
  ringClass: 'great',
  radiusM: 153_000_000_000,
  widthM: 1_600_000_000,
  circumferenceM: 961_327_352_043,
  gravityG: 1,
  spinMps: 1_225_000,
  rotationS: 784_757,
  star: {
    starClass: 'yellow',
    luminositySun: 1,
    colorRGB: [1, 0.98, 0.94],
    angularRadiusRad: 0.0046,
  },
  light: {
    kind: 'orbital',
    orbit: { tiltRad: 0.05, dayLengthS: 86400, phase: 0 },
  },
  oceanFraction: 0.5,
  atmosphere: { density: 1, tintRGB: [0.55, 0.78, 1], haze: 0.25 },
  condition: 'pristine',
  rimWallHeightM: 102_000,
};

function isBenchShotSearch(win: Pick<Window, 'location'> | undefined): boolean {
  try {
    return new URLSearchParams(win?.location?.search ?? '').get('benchShot') === '1';
  } catch {
    return false;
  }
}

export function attachFlightDeck(app: App, opts: AttachFlightDeckOptions = {}): FlightDeckHandle {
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
  let activeSpec: RingSpec = app.spec ?? DEFAULT_FALLBACK_SPEC;
  let liveSpinMps: number | undefined;
  let liveGravityG: number | undefined;
  let latestCraft: CraftTelemetry | null = null;
  let latestView: AppViewSnapshot;
  try {
    latestView = app.readCurrentView?.() ?? {
      pos: { ts0: 0, s: 0, u: 0, h: 12 },
      look: [0, 0],
      timeS: 0,
      mode: 'fly',
    };
  } catch {
    latestView = {
      pos: { ts0: 0, s: 0, u: 0, h: 12 },
      look: [0, 0],
      timeS: 0,
      mode: 'fly',
    };
  }
  let prevPos: RingPos | null = null;
  let prevLook: readonly [number, number] | null = null;
  let manualProfile: FlightDeckProfile | null = null;
  let boostCharge01 = 1;
  let rafId: number | undefined;
  let lastFrameMs: number | undefined;

  const isDocHidden = (): boolean => {
    try {
      return Boolean(doc?.hidden);
    } catch {
      return false;
    }
  };

  const ui = createFlightDeckUi({
    doc,
    onSelectProfile(nextProfile) {
      if (stopped) return;
      manualProfile = nextProfile;
      try {
        obs.event('flight_deck.profile', { profile: nextProfile });
      } catch {
        // Isolate telemetry failures.
      }
      refresh(0);
    },
    onRequestClose() {
      if (stopped) return;
      toggle(false);
    },
  });

  function resolveProfile(): FlightDeckProfile {
    if (manualProfile) return manualProfile;
    if (latestCraft) return profileFromCraftTier(latestCraft.tier);
    return latestView.mode === 'fly' ? 'flycycle' : 'walk';
  }

  function effectiveSpec(): RingSpec {
    if (liveSpinMps === undefined && liveGravityG === undefined) return activeSpec;
    return {
      ...activeSpec,
      spinMps: liveSpinMps ?? activeSpec.spinMps,
      gravityG: liveGravityG ?? activeSpec.gravityG,
    };
  }

  function refresh(dtS = 0): void {
    if (stopped) return;
    let live: ReturnType<App['readLiveView']> = null;
    try {
      live = app.readLiveView?.() ?? null;
    } catch {
      live = null;
    }
    if (live) {
      latestView = {
        pos: live.pos,
        look: live.look,
        timeS: latestView.timeS,
        mode: latestView.mode,
      };
    } else {
      try {
        const cur = app.readCurrentView?.();
        if (cur) latestView = cur;
      } catch {
        // Retain last known view snapshot cleanly.
      }
    }

    const profile = resolveProfile();
    const boosting = latestCraft?.boostActive ?? false;
    if (!latestCraft && dtS > 0) {
      boostCharge01 = stepBoostCharge01(boostCharge01, boosting, dtS, profile);
    }

    const telemetry = computeFlightDeckTelemetry({
      spec: effectiveSpec(),
      pos: latestView.pos,
      prevPos,
      look: latestView.look,
      prevLook,
      dtS,
      profile,
      craft: latestCraft,
      boostCharge01,
      boosting,
    });
    ui.update(telemetry);

    prevPos = latestView.pos;
    prevLook = latestView.look;
  }

  function scheduleLoop(): void {
    if (stopped || !ui.isVisible() || isDocHidden() || !rafFn || rafId !== undefined) return;
    const step = (nowMs: number) => {
      rafId = undefined;
      if (stopped || !ui.isVisible() || isDocHidden()) return;
      const dtS =
        lastFrameMs !== undefined && Number.isFinite(nowMs) && nowMs > lastFrameMs
          ? Math.min(0.25, (nowMs - lastFrameMs) / 1000)
          : 0;
      lastFrameMs = nowMs;
      refresh(dtS);
      scheduleLoop();
    };
    try {
      rafId = rafFn(step);
    } catch {
      rafId = undefined;
    }
  }

  function cancelLoop(): void {
    if (rafId !== undefined && cancelRafFn) {
      try {
        cancelRafFn(rafId);
      } catch {
        // Ignore teardown cancelAnimationFrame failures.
      }
    }
    rafId = undefined;
    lastFrameMs = undefined;
  }

  function toggle(visible?: boolean): void {
    if (stopped) return;
    const next = visible ?? !ui.isVisible();
    ui.setVisible(next);
    try {
      obs.event('flight_deck.toggle', { visible: next });
    } catch {
      // Isolate telemetry failures.
    }
    if (next) {
      refresh(0);
      scheduleLoop();
    } else {
      cancelLoop();
    }
  }

  function setProfile(profile: FlightDeckProfile): void {
    if (stopped) return;
    manualProfile = profile;
    refresh(0);
  }

  const unsubs: Array<() => void> = [];

  if (app.sim && typeof app.sim.on === 'function') {
    try {
      unsubs.push(
        app.sim.on('view', (msg) => {
          if (stopped || !msg) return;
          latestView = { pos: msg.pos, look: msg.look, timeS: msg.timeS, mode: msg.mode };
          if (typeof msg.spinMps === 'number' && Number.isFinite(msg.spinMps) && msg.spinMps >= 0) {
            liveSpinMps = msg.spinMps;
          }
          if (
            typeof msg.gravityG === 'number' &&
            Number.isFinite(msg.gravityG) &&
            msg.gravityG >= 0
          ) {
            liveGravityG = msg.gravityG;
          }
          if (ui.isVisible() && rafId === undefined) refresh(0);
        }),
      );
      unsubs.push(
        app.sim.on('craft', (msg) => {
          if (stopped) return;
          latestCraft = msg;
          if (ui.isVisible() && rafId === undefined) refresh(0);
        }),
      );
    } catch {
      // Isolate sim listener registration errors.
    }
  }

  if (typeof app.onRingChange === 'function') {
    try {
      unsubs.push(
        app.onRingChange((next: AppRingUpdate) => {
          if (stopped || !next?.spec) return;
          activeSpec = next.spec;
          liveSpinMps = undefined;
          liveGravityG = undefined;
          prevPos = null;
          prevLook = null;
          if (ui.isVisible()) refresh(0);
        }),
      );
    } catch {
      // Isolate ring change registration errors.
    }
  }

  const onVisibilityChange = () => {
    if (stopped) return;
    if (isDocHidden()) {
      cancelLoop();
    } else if (ui.isVisible()) {
      refresh(0);
      scheduleLoop();
    }
  };
  if (doc && typeof doc.addEventListener === 'function') {
    try {
      doc.addEventListener('visibilitychange', onVisibilityChange);
      unsubs.push(() => {
        doc.removeEventListener('visibilitychange', onVisibilityChange);
      });
    } catch {
      // Ignore synthetic document visibility listener failures.
    }
  }

  const onWindowKeyDown = (e: KeyboardEvent) => {
    if (stopped) return;
    if (e.code === 'Escape' && ui.isVisible()) {
      if (hasCleanModeActive(doc) || isModalBlocked(doc)) return;
      toggle(false);
      return;
    }
    if (shouldIgnoreFlightDeckHotkey(e, doc)) return;
    e.preventDefault();
    toggle();
  };

  if (win && typeof win.addEventListener === 'function') {
    try {
      win.addEventListener('keydown', onWindowKeyDown);
      unsubs.push(() => {
        win.removeEventListener('keydown', onWindowKeyDown);
      });
    } catch {
      // Ignore synthetic window keydown listener failures.
    }
  }

  const startOpen = opts.initialVisible ?? !isBenchShotSearch(win);
  if (startOpen) {
    ui.setVisible(true);
    refresh(0);
    scheduleLoop();
  }

  function stop(): void {
    if (stopped) return;
    stopped = true;
    cancelLoop();
    while (unsubs.length > 0) {
      const fn = unsubs.pop();
      try {
        fn?.();
      } catch {
        // Isolate teardown errors so remaining listeners and UI clean up.
      }
    }
    try {
      ui.destroy();
    } catch {
      // Isolate UI destroy errors.
    }
  }

  return {
    ui,
    toggle,
    setProfile,
    refresh,
    stop,
  };
}

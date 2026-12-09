import type { CraftTelemetry, RingPos, RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { App, AppRingUpdate, AppViewSnapshot } from '../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import {
  type AltimeterBand,
  loadAltimeterMutedPref,
  sampleSonicAltimeter,
  saveAltimeterMutedPref,
} from './altimeter.ts';
import { createSonicAltimeterUi, type SonicAltimeterUiHandle } from './ui.ts';

export const SONIC_ALTIMETER_FLAG = 'sonic-altimeter';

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
 * Collision-free hotkey guard for `Alt+Shift+V` (`KeyV` toggles scale-guide;
 * `Shift+V` toggles gear visor). Protects IME, Shadow DOM targets, inputs, modals, and `.aw-clean`.
 */
export function shouldIgnoreSonicAltimeterHotkey(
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
  if (!e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey || e.code !== 'KeyV') return true;
  if (hasCleanModeActive(doc)) return true;
  if (isModalBlocked(doc)) return true;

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

export interface AttachSonicAltimeterOptions {
  readonly doc?: Document;
  readonly win?: Window & typeof globalThis;
  readonly storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
  readonly initialVisible?: boolean;
  readonly createAudioContext?: () => AudioContext;
  readonly raf?: (cb: FrameRequestCallback) => number;
  readonly cancelRaf?: (id: number) => void;
}

export interface SonicAltimeterHandle {
  readonly ui: SonicAltimeterUiHandle;
  toggle(visible?: boolean): void;
  setMuted(muted: boolean): void;
  isMuted(): boolean;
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
  light: { kind: 'orbital', orbit: { tiltRad: 0.05, dayLengthS: 86_400, phase: 0 } },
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

export function attachSonicAltimeter(
  app: App,
  opts: AttachSonicAltimeterOptions = {},
): SonicAltimeterHandle {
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
  let latestCraft: CraftTelemetry | null = null;
  let latestView: AppViewSnapshot = app.readCurrentView?.() ?? {
    pos: { ts0: 0, s: 0, u: 0, h: 12 },
    look: [0, 0],
    timeS: 0,
    mode: 'fly',
  };
  let prevPos: RingPos | null = null;
  let muted = loadAltimeterMutedPref(opts.storage);
  let audioCtx: AudioContext | null = null;
  let lastCueBand: AltimeterBand = 'CRUISE';
  let rafId: number | undefined;
  let lastFrameMs: number | undefined;

  function playCue(band: AltimeterBand): void {
    if (stopped || muted || band === 'CRUISE' || !ui.isVisible()) return;
    try {
      if (!audioCtx) {
        const Ctor =
          opts.createAudioContext ??
          (typeof win?.AudioContext === 'function' ? () => new win.AudioContext() : undefined);
        if (!Ctor) return;
        audioCtx = Ctor();
      }
      if (audioCtx.state === 'suspended' && typeof audioCtx.resume === 'function') {
        void audioCtx.resume().catch(() => {});
      }
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      const now = audioCtx.currentTime;
      osc.type = 'sine';
      osc.frequency.value = band === 'LOW' ? 520 : band === 'RIMWALL' ? 660 : 880;
      gain.gain.setValueAtTime(0.06, now);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.11);
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start(now);
      osc.stop(now + 0.12);
    } catch {
      // Optional WebAudio advisory cue never disrupts altimeter telemetry.
    }
  }

  const ui = createSonicAltimeterUi({
    doc,
    onToggleMute() {
      setMuted(!muted);
    },
    onRequestClose() {
      toggle(false);
    },
  });

  function refresh(dtS = 0): void {
    if (stopped) return;
    const live = app.readLiveView();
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

    const sample = sampleSonicAltimeter({
      spec: activeSpec,
      pos: latestView.pos,
      prevPos,
      dtS,
      craft: latestCraft,
    });
    ui.update(sample, muted);
    if (sample.band !== lastCueBand) {
      lastCueBand = sample.band;
      if (sample.band !== 'CRUISE') playCue(sample.band);
    }
    prevPos = latestView.pos;
  }

  function scheduleLoop(): void {
    if (stopped || !ui.isVisible() || !rafFn || rafId !== undefined) return;
    const step = (nowMs: number) => {
      rafId = undefined;
      if (stopped || !ui.isVisible()) return;
      const dtS =
        lastFrameMs !== undefined && Number.isFinite(nowMs) && nowMs > lastFrameMs
          ? Math.min(0.25, (nowMs - lastFrameMs) / 1000)
          : 0;
      lastFrameMs = nowMs;
      refresh(dtS);
      scheduleLoop();
    };
    rafId = rafFn(step);
  }

  function cancelLoop(): void {
    if (rafId !== undefined && cancelRafFn) {
      cancelRafFn(rafId);
    }
    rafId = undefined;
    lastFrameMs = undefined;
  }

  function setMuted(nextMuted: boolean): void {
    if (stopped) return;
    muted = Boolean(nextMuted);
    saveAltimeterMutedPref(muted, opts.storage);
    obs.event('sonic_altimeter.mute', { muted });
    refresh(0);
    ui.setStatus(muted ? 'Advisory tone cues muted.' : 'Advisory tone cues armed.');
  }

  function toggle(visible?: boolean): void {
    if (stopped) return;
    const next = visible ?? !ui.isVisible();
    ui.setVisible(next);
    obs.event('sonic_altimeter.toggle', { visible: next });
    if (next) {
      refresh(0);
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
  }

  if (typeof app.onRingChange === 'function') {
    unsubs.push(
      app.onRingChange((next: AppRingUpdate) => {
        if (stopped) return;
        activeSpec = next.spec;
        prevPos = null;
        if (ui.isVisible()) refresh(0);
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
    if (shouldIgnoreSonicAltimeterHotkey(e, doc)) return;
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
    refresh(0);
    scheduleLoop();
  }

  function stop(): void {
    if (stopped) return;
    stopped = true;
    cancelLoop();
    while (unsubs.length > 0) {
      unsubs.pop()?.();
    }
    if (audioCtx && typeof audioCtx.close === 'function') {
      void audioCtx.close().catch(() => {});
    }
    audioCtx = null;
    ui.destroy();
  }

  return {
    ui,
    toggle,
    setMuted,
    isMuted: () => muted,
    refresh,
    stop,
  };
}

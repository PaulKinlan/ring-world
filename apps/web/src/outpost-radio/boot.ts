// Runtime controller for `?flags=outpost-radio` (#2330): drives procedural 118.0–136.0 MHz
// station telemetry, collision-free `Alt+Shift+R` toggle, mute-safe WebAudio monitor, and full cleanup.
import { obs } from '@arcward/obs';
import type { App } from '../app.ts';
import {
  AUDIO_A11Y_CHANGE_EVENT,
  AUDIO_MUTE_CHANGE_EVENT,
  AUDIO_MUTE_STORAGE_KEY,
  readStoredAudioA11yPreferences,
} from '../audio/a11y-bridge.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import {
  buildOutpostStations,
  evaluateOutpostRadio,
  type OutpostRadioSnapshot,
  RADIO_DEFAULT_FREQ_MHZ,
  stepScanFrequency,
  tuneFrequencyMhz,
} from './model.ts';
import { createOutpostRadioUi, type OutpostRadioUiHandle } from './ui.ts';

export const OUTPOST_RADIO_HOTKEY_CODE = 'KeyR';
export const OUTPOST_RADIO_STORAGE_KEY = 'arcward.outpost-radio.freq.v1';

function hasCleanModeActive(doc: Document | null | undefined): boolean {
  if (!doc) return false;
  try {
    if (doc.documentElement?.classList?.contains('aw-clean')) return true;
  } catch {
    // Ignore non-standard document mocks.
  }
  try {
    if (doc.body?.classList?.contains('aw-clean')) return true;
  } catch {
    // Ignore non-standard document mocks.
  }
  if (typeof doc.querySelector === 'function') {
    try {
      if (doc.querySelector('.aw-ui.aw-clean, .aw-clean') != null) return true;
    } catch {
      // Ignore throwing querySelector stubs.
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

function isTargetEditable(ev: KeyboardEvent, doc: Document | null | undefined): boolean {
  if (typeof ev.composedPath === 'function') {
    try {
      const path = ev.composedPath();
      if (Array.isArray(path)) {
        for (const node of path) {
          if (isEditableKeyTarget(node)) return true;
        }
      }
    } catch {
      // Fall back to ev.target / doc.activeElement.
    }
  }
  if (isEditableKeyTarget(ev.target)) return true;
  try {
    if (isEditableKeyTarget(doc?.activeElement)) return true;
  } catch {
    // Ignore restricted activeElement getters.
  }
  return false;
}

/**
 * Shared #5106 hotkey guard for `Alt+Shift+R`.
 * Strictly requires `altKey && shiftKey && !ctrlKey && !metaKey` so it never collides
 * with `KeyR` (`ring-picker` / `craft`) or `Shift+R` (`craft-ghost`), and guards
 * IME `229`, modals, editable targets, and Clean View.
 */
export function shouldIgnoreOutpostRadioHotkey(
  ev: KeyboardEvent | null | undefined,
  doc: Document | null | undefined = typeof document !== 'undefined' ? document : undefined,
): boolean {
  if (!ev || ev.defaultPrevented || ev.repeat) return true;
  if (ev.isComposing || ev.keyCode === 229) return true;
  if (!ev.altKey || !ev.shiftKey || ev.ctrlKey || ev.metaKey) return true;
  if (ev.code !== OUTPOST_RADIO_HOTKEY_CODE) return true;
  if (isTargetEditable(ev, doc)) return true;
  if (hasCleanModeActive(doc) || isModalBlocked(doc)) return true;
  return false;
}

function readStoredFreqMhz(storage?: Pick<Storage, 'getItem'> | null): number {
  let target = storage;
  if (target === undefined) {
    try {
      target = typeof window !== 'undefined' ? window.localStorage : null;
    } catch {
      target = null;
    }
  }
  if (!target || typeof target.getItem !== 'function') return RADIO_DEFAULT_FREQ_MHZ;
  try {
    const raw = target.getItem(OUTPOST_RADIO_STORAGE_KEY);
    if (!raw) return RADIO_DEFAULT_FREQ_MHZ;
    return tuneFrequencyMhz(Number.parseFloat(raw));
  } catch {
    return RADIO_DEFAULT_FREQ_MHZ;
  }
}

function writeStoredFreqMhz(freqMhz: number, storage?: Pick<Storage, 'setItem'> | null): void {
  let target = storage;
  if (target === undefined) {
    try {
      target = typeof window !== 'undefined' ? window.localStorage : null;
    } catch {
      target = null;
    }
  }
  if (!target || typeof target.setItem !== 'function') return;
  try {
    target.setItem(OUTPOST_RADIO_STORAGE_KEY, tuneFrequencyMhz(freqMhz).toFixed(1));
  } catch {
    // Private browsing or storage quota errors must never break receiver state.
  }
}

function readStoredMute(storage?: Pick<Storage, 'getItem'> | null): boolean {
  let target = storage;
  if (target === undefined) {
    try {
      target = typeof window !== 'undefined' ? window.localStorage : null;
    } catch {
      target = null;
    }
  }
  if (!target || typeof target.getItem !== 'function') return false;
  try {
    return target.getItem(AUDIO_MUTE_STORAGE_KEY) === 'muted';
  } catch {
    return false;
  }
}

interface MonitorAudioSynth {
  update(snapshot: OutpostRadioSnapshot, muted: boolean): void;
  stop(): void;
}

function createMonitorAudioSynth(
  win: Window | undefined,
  storage?: Pick<Storage, 'getItem'> | null,
): MonitorAudioSynth {
  const Ctor = (win as (Window & { AudioContext?: typeof AudioContext }) | undefined)?.AudioContext;
  if (typeof Ctor !== 'function') {
    return {
      update() {},
      stop() {},
    };
  }
  let ctx: AudioContext | null = null;
  let osc: OscillatorNode | null = null;
  let gain: GainNode | null = null;
  let closed = false;

  try {
    ctx = new Ctor();
    osc = ctx.createOscillator();
    gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = 620;
    gain.gain.value = 0;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    void ctx.resume?.().catch(() => {});
  } catch {
    try {
      osc?.stop();
      osc?.disconnect();
      gain?.disconnect();
    } catch {
      // Ignore partial node cleanup failures.
    }
    try {
      void ctx?.close?.();
    } catch {
      // Ignore close failures on partial AudioContext.
    }
    osc = null;
    gain = null;
    ctx = null;
    closed = true;
    return {
      update() {},
      stop() {},
    };
  }

  return {
    update(snapshot, muted) {
      if (closed || !ctx || !osc || !gain) return;
      const prefs = readStoredAudioA11yPreferences(storage);
      const level =
        muted || !snapshot.locked ? 0 : snapshot.locked.signalStrength * prefs.uiGain * 0.04;
      const hz = snapshot.locked ? 520 + (snapshot.locked.station.freqMhz - 118) * 14 : 440;
      try {
        osc.frequency.setValueAtTime(hz, ctx.currentTime);
        gain.gain.setValueAtTime(level, ctx.currentTime);
      } catch {
        // Ignore stopped AudioContext parameter writes.
      }
    },
    stop() {
      if (closed) return;
      closed = true;
      try {
        osc?.stop();
        osc?.disconnect();
        gain?.disconnect();
      } catch {
        // Ignore teardown errors on stub or closed nodes.
      }
      try {
        void ctx?.close?.();
      } catch {
        // Ignore close errors.
      }
      osc = null;
      gain = null;
      ctx = null;
    },
  };
}

export interface AttachOutpostRadioOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly ui?: OutpostRadioUiHandle;
  readonly storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
}

export interface OutpostRadioController {
  readonly open: boolean;
  readonly tunedMhz: number;
  setOpen(next: boolean): void;
  toggleOpen(): void;
  tune(freqMhz: number): void;
  scan(dir: -1 | 1): void;
  stop(): void;
}

export function attachOutpostRadio(
  app: App,
  options: AttachOutpostRadioOptions = {},
): OutpostRadioController {
  const doc = options.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = options.win ?? (typeof window !== 'undefined' ? window : undefined);
  const storage = options.storage;

  let stopped = false;
  let currentSpec = app.spec;
  let tunedMhz = readStoredFreqMhz(storage);
  let monitorEnabled = false;
  let audioMuted = readStoredMute(storage);
  let monitorSynth: MonitorAudioSynth | null = null;
  let rafId = 0;
  let lastLockedId: string | null = null;
  let lastSnapshot: OutpostRadioSnapshot | null = null;

  const syncOnce = (): void => {
    if (stopped) return;
    const currentView = app.readCurrentView?.();
    const liveView = currentView ? null : app.readLiveView?.();
    const pos = currentView?.pos ?? liveView?.pos ?? null;
    const timeS = currentView?.timeS ?? 0;
    const snap = evaluateOutpostRadio(currentSpec, pos, tunedMhz, timeS);
    lastSnapshot = snap;
    ui?.update(snap);
    if (monitorEnabled && monitorSynth) {
      monitorSynth.update(snap, audioMuted);
    }
    const lockedId = snap.locked?.station.id ?? null;
    if (lockedId !== lastLockedId) {
      lastLockedId = lockedId;
      try {
        obs.event('hud.outpost_radio.station', {
          tunedMhz: snap.tunedMhz,
          callsign: snap.locked?.station.callsign ?? null,
          signalDb: snap.locked?.signalDb ?? null,
        });
      } catch {
        // Telemetry errors must never disrupt receiver updates.
      }
    }
  };

  const setMonitorEnabled = (next: boolean): void => {
    if (stopped) return;
    const clean = Boolean(next);
    if (monitorEnabled === clean) return;
    monitorEnabled = clean;
    if (!monitorEnabled) {
      monitorSynth?.stop();
      monitorSynth = null;
    } else if (!monitorSynth) {
      monitorSynth = createMonitorAudioSynth(win, storage);
      if (lastSnapshot) monitorSynth.update(lastSnapshot, audioMuted);
    }
    ui?.setMonitorState(monitorEnabled, audioMuted);
  };

  const ui: OutpostRadioUiHandle | null =
    options.ui ??
    (doc && typeof doc.createElement === 'function'
      ? createOutpostRadioUi({
          doc,
          initialFreqMhz: tunedMhz,
          onToggle(open) {
            openState = open;
            try {
              obs.event('hud.outpost_radio.toggle', { open });
            } catch {
              // Ignore telemetry failures.
            }
            if (openState) syncOnce();
          },
          onTune(freqMhz) {
            tune(freqMhz);
          },
          onScan(dir) {
            scan(dir);
          },
          onMonitorToggle(enabled) {
            setMonitorEnabled(enabled);
          },
        })
      : null);

  ui?.setMonitorState(monitorEnabled, audioMuted);

  let openState = ui ? ui.isOpen() : true;

  const setOpen = (next: boolean): void => {
    if (stopped) return;
    const clean = Boolean(next);
    if (openState === clean) return;
    openState = clean;
    ui?.setOpen(openState);
    try {
      obs.event('hud.outpost_radio.toggle', { open: openState });
    } catch {
      // Ignore telemetry failures.
    }
    if (openState) syncOnce();
  };

  const toggleOpen = (): void => {
    setOpen(!(ui ? ui.isOpen() : openState));
  };

  const tune = (freqMhz: number): void => {
    if (stopped) return;
    const next = tuneFrequencyMhz(freqMhz);
    if (next === tunedMhz) return;
    tunedMhz = next;
    writeStoredFreqMhz(tunedMhz, storage);
    syncOnce();
  };

  const scan = (dir: -1 | 1): void => {
    if (stopped) return;
    const stations = buildOutpostStations(currentSpec);
    const next = stepScanFrequency(stations, tunedMhz, dir);
    tunedMhz = next;
    writeStoredFreqMhz(tunedMhz, storage);
    syncOnce();
  };

  const onKeydown = (ev: KeyboardEvent): void => {
    if (stopped) return;
    if (
      openState &&
      ev.code === 'Escape' &&
      !ev.defaultPrevented &&
      !ev.repeat &&
      !ev.isComposing &&
      ev.keyCode !== 229 &&
      !hasCleanModeActive(doc) &&
      !isModalBlocked(doc)
    ) {
      const target = ev.target as Node | null;
      if (
        target &&
        ui?.root &&
        typeof ui.root.contains === 'function' &&
        ui.root.contains(target)
      ) {
        ev.preventDefault();
        setOpen(false);
        try {
          ui.toggleBtn.focus?.();
        } catch {
          // Ignore focus failures in synthetic DOMs.
        }
        return;
      }
    }
    if (shouldIgnoreOutpostRadioHotkey(ev, doc)) return;
    ev.preventDefault();
    toggleOpen();
  };
  win?.addEventListener?.('keydown', onKeydown);

  const onMuteChange = (ev: Event): void => {
    if (stopped) return;
    const detail = (ev as CustomEvent<{ muted?: unknown }>).detail;
    if (detail && typeof detail.muted === 'boolean') {
      audioMuted = detail.muted;
      ui?.setMonitorState(monitorEnabled, audioMuted);
      if (monitorEnabled && monitorSynth && lastSnapshot) {
        monitorSynth.update(lastSnapshot, audioMuted);
      }
    }
  };
  const onA11yChange = (): void => {
    if (stopped || !monitorEnabled || !monitorSynth || !lastSnapshot) return;
    monitorSynth.update(lastSnapshot, audioMuted);
  };
  doc?.addEventListener?.(AUDIO_MUTE_CHANGE_EVENT, onMuteChange);
  doc?.addEventListener?.(AUDIO_A11Y_CHANGE_EVENT, onA11yChange);

  const scheduleTick = (): void => {
    if (stopped || !win || typeof win.requestAnimationFrame !== 'function') return;
    if (doc?.visibilityState === 'hidden') return;
    rafId = win.requestAnimationFrame(() => {
      rafId = 0;
      if (stopped) return;
      syncOnce();
      scheduleTick();
    });
  };

  const onVisibilityChange = (): void => {
    if (stopped) return;
    if (doc?.visibilityState === 'hidden') {
      if (rafId && win && typeof win.cancelAnimationFrame === 'function') {
        win.cancelAnimationFrame(rafId);
        rafId = 0;
      }
      return;
    }
    syncOnce();
    if (!rafId) scheduleTick();
  };
  doc?.addEventListener?.('visibilitychange', onVisibilityChange);

  const unsubRing =
    app.onRingChange?.((next) => {
      if (stopped) return;
      currentSpec = next.spec;
      syncOnce();
    }) ?? null;

  syncOnce();
  scheduleTick();

  return {
    get open() {
      return ui ? ui.isOpen() : openState;
    },
    get tunedMhz() {
      return tunedMhz;
    },
    setOpen,
    toggleOpen,
    tune,
    scan,
    stop() {
      if (stopped) return;
      stopped = true;
      openState = false;
      if (rafId && win && typeof win.cancelAnimationFrame === 'function') {
        win.cancelAnimationFrame(rafId);
        rafId = 0;
      }
      monitorEnabled = false;
      monitorSynth?.stop();
      monitorSynth = null;
      unsubRing?.();
      win?.removeEventListener?.('keydown', onKeydown);
      doc?.removeEventListener?.('visibilitychange', onVisibilityChange);
      doc?.removeEventListener?.(AUDIO_MUTE_CHANGE_EVENT, onMuteChange);
      doc?.removeEventListener?.(AUDIO_A11Y_CHANGE_EVENT, onA11yChange);
      ui?.destroy();
    },
  };
}

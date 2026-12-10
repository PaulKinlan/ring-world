// Runtime controller for `?flags=ambient-mixer` (#2330): drives Wind/Water/Fauna/Chimes/Glider
// gain sliders + Solo/Mute, collision-free `Alt+Shift+]`, mute-safe AudioContext monitor, and cleanup.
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
  AMBIENT_LAYER_IDS,
  AMBIENT_MIXER_EVENT,
  type AmbientLayerId,
  type AmbientMixerSnapshot,
  type AmbientMixerState,
  createDefaultAmbientMixerState,
  evaluateAmbientMixer,
  loadAmbientMixerState,
  saveAmbientMixerState,
  updateAmbientLayer,
  updateAmbientMasterGain,
} from './model.ts';
import { type AmbientMixerUiHandle, createAmbientMixerUi } from './ui.ts';

export const AMBIENT_MIXER_HOTKEY_CODE = 'BracketRight';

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
 * Shared #5106 hotkey guard for `Alt+Shift+]` (`BracketRight`).
 * Strictly requires `altKey && shiftKey && !ctrlKey && !metaKey && code === 'BracketRight'`
 * so it never collides with `BracketRight` speed/building, `Alt+Shift+[` (`ring-codex`), or
 * `Alt+Shift+.` (`thermal-radar`), and guards IME `229`, modals, editable targets, and Clean View.
 */
export function shouldIgnoreAmbientMixerHotkey(
  ev: KeyboardEvent | null | undefined,
  doc: Document | null | undefined = typeof document !== 'undefined' ? document : undefined,
): boolean {
  if (!ev || ev.defaultPrevented || ev.repeat) return true;
  if (ev.isComposing || ev.keyCode === 229) return true;
  if (!ev.altKey || !ev.shiftKey || ev.ctrlKey || ev.metaKey) return true;
  if (ev.code !== AMBIENT_MIXER_HOTKEY_CODE) return true;
  if (isTargetEditable(ev, doc)) return true;
  if (hasCleanModeActive(doc) || isModalBlocked(doc)) return true;
  return false;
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

interface AmbientMonitorSynth {
  update(snapshot: AmbientMixerSnapshot): void;
  stop(): void;
}

const STEM_HZ: Readonly<Record<AmbientLayerId, number>> = {
  wind: 146.83,
  water: 196.0,
  fauna: 293.66,
  chimes: 440.0,
  glider: 587.33,
};

function createAmbientMonitorSynth(win: Window | undefined): AmbientMonitorSynth {
  const Ctor = (win as (Window & { AudioContext?: typeof AudioContext }) | undefined)?.AudioContext;
  if (typeof Ctor !== 'function') {
    return {
      update() {},
      stop() {},
    };
  }
  let ctx: AudioContext | null = null;
  const oscs: OscillatorNode[] = [];
  const gains = new Map<AmbientLayerId, GainNode>();
  let closed = false;

  try {
    ctx = new Ctor();
    for (const id of AMBIENT_LAYER_IDS) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = STEM_HZ[id];
      gain.gain.value = 0;
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      oscs.push(osc);
      gains.set(id, gain);
    }
    void ctx.resume?.().catch(() => {});
  } catch {
    for (const osc of oscs) {
      try {
        osc.stop();
        osc.disconnect();
      } catch {
        // Ignore partial cleanup.
      }
    }
    for (const g of gains.values()) {
      try {
        g.disconnect();
      } catch {
        // Ignore partial cleanup.
      }
    }
    try {
      void ctx?.close?.();
    } catch {
      // Ignore partial AudioContext close failures.
    }
    oscs.length = 0;
    gains.clear();
    ctx = null;
    closed = true;
    return {
      update() {},
      stop() {},
    };
  }

  return {
    update(snapshot) {
      if (closed || !ctx) return;
      for (const id of AMBIENT_LAYER_IDS) {
        const g = gains.get(id);
        if (!g) continue;
        const level = snapshot.globalMuted ? 0 : snapshot.effectiveGains[id] * 0.015;
        try {
          g.gain.setValueAtTime(level, ctx.currentTime);
        } catch {
          // Ignore writes after context teardown.
        }
      }
    },
    stop() {
      if (closed) return;
      closed = true;
      for (const osc of oscs) {
        try {
          osc.stop();
          osc.disconnect();
        } catch {
          // Ignore teardown failures.
        }
      }
      for (const g of gains.values()) {
        try {
          g.disconnect();
        } catch {
          // Ignore teardown failures.
        }
      }
      try {
        void ctx?.close?.();
      } catch {
        // Ignore AudioContext close failures.
      }
      oscs.length = 0;
      gains.clear();
      ctx = null;
    },
  };
}

export interface AttachAmbientMixerOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly ui?: AmbientMixerUiHandle;
  readonly storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
}

export interface AmbientMixerController {
  readonly open: boolean;
  readonly state: AmbientMixerState;
  setOpen(next: boolean): void;
  toggleOpen(): void;
  setMasterGain(gain: number): void;
  setLayerGain(layerId: AmbientLayerId, gain: number): void;
  toggleLayerSolo(layerId: AmbientLayerId): void;
  toggleLayerMute(layerId: AmbientLayerId): void;
  reset(): void;
  stop(): void;
}

export function attachAmbientMixer(
  app: App,
  options: AttachAmbientMixerOptions = {},
): AmbientMixerController {
  const doc = options.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = options.win ?? (typeof window !== 'undefined' ? window : undefined);
  const storage = options.storage;

  let stopped = false;
  let currentSpec = app.spec;
  let state = loadAmbientMixerState(storage);
  let globalMuted = readStoredMute(storage);
  let a11yPrefs = readStoredAudioA11yPreferences(storage);
  let monitorEnabled = false;
  let monitorSynth: AmbientMonitorSynth | null = null;
  let rafId = 0;
  let lastSnapshot: AmbientMixerSnapshot | null = null;

  const emitMixerEvent = (snapshot: AmbientMixerSnapshot): void => {
    if (!doc || typeof doc.dispatchEvent !== 'function' || typeof CustomEvent !== 'function') {
      return;
    }
    try {
      doc.dispatchEvent(
        new CustomEvent(AMBIENT_MIXER_EVENT, {
          detail: {
            state: snapshot.state,
            effectiveGains: snapshot.effectiveGains,
            anySolo: snapshot.anySolo,
            globalMuted: snapshot.globalMuted,
          },
        }),
      );
    } catch {
      // Ignore synthetic document dispatch errors.
    }
  };

  const syncOnce = (broadcast = false): void => {
    if (stopped) return;
    const currentView = app.readCurrentView?.();
    const liveView = currentView ? null : app.readLiveView?.();
    const pos = currentView?.pos ?? liveView?.pos ?? null;
    const timeS = currentView?.timeS ?? 0;
    const snap = evaluateAmbientMixer(currentSpec, pos, state, globalMuted, timeS, a11yPrefs);
    lastSnapshot = snap;
    ui?.update(snap);
    if (monitorEnabled && monitorSynth) {
      monitorSynth.update(snap);
    }
    if (broadcast) emitMixerEvent(snap);
  };

  const commitState = (next: AmbientMixerState): void => {
    if (stopped) return;
    state = next;
    saveAmbientMixerState(state, storage);
    syncOnce(true);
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
      monitorSynth = createAmbientMonitorSynth(win);
      if (lastSnapshot) monitorSynth.update(lastSnapshot);
    }
    ui?.setMonitorState(monitorEnabled, globalMuted);
  };

  const ui: AmbientMixerUiHandle | null =
    options.ui ??
    (doc && typeof doc.createElement === 'function'
      ? createAmbientMixerUi({
          doc,
          onToggle(open) {
            openState = open;
            try {
              obs.event('hud.ambient_mixer.toggle', { open });
            } catch {
              // Ignore telemetry failures.
            }
            if (openState) syncOnce(false);
          },
          onMasterChange(gain) {
            commitState(updateAmbientMasterGain(state, gain));
          },
          onLayerGainChange(layerId, gain) {
            commitState(updateAmbientLayer(state, layerId, { gain }));
          },
          onLayerSoloToggle(layerId) {
            commitState(updateAmbientLayer(state, layerId, { solo: !state.layers[layerId].solo }));
          },
          onLayerMuteToggle(layerId) {
            commitState(
              updateAmbientLayer(state, layerId, { muted: !state.layers[layerId].muted }),
            );
          },
          onMonitorToggle(enabled) {
            setMonitorEnabled(enabled);
          },
          onReset() {
            commitState(createDefaultAmbientMixerState());
          },
        })
      : null);

  ui?.setMonitorState(monitorEnabled, globalMuted);

  let openState = ui ? ui.isOpen() : true;

  const setOpen = (next: boolean): void => {
    if (stopped) return;
    const clean = Boolean(next);
    if (openState === clean) return;
    openState = clean;
    ui?.setOpen(openState);
    try {
      obs.event('hud.ambient_mixer.toggle', { open: openState });
    } catch {
      // Ignore telemetry failures.
    }
    if (openState) syncOnce(false);
  };

  const toggleOpen = (): void => {
    setOpen(!(ui ? ui.isOpen() : openState));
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
    if (shouldIgnoreAmbientMixerHotkey(ev, doc)) return;
    ev.preventDefault();
    toggleOpen();
  };
  win?.addEventListener?.('keydown', onKeydown, true);

  const onMuteChange = (ev: Event): void => {
    if (stopped) return;
    const detail = (ev as CustomEvent<{ muted?: unknown }>).detail;
    if (detail && typeof detail.muted === 'boolean') {
      globalMuted = detail.muted;
      ui?.setMonitorState(monitorEnabled, globalMuted);
      syncOnce(true);
    }
  };
  const onA11yChange = (): void => {
    if (stopped) return;
    a11yPrefs = readStoredAudioA11yPreferences(storage);
    syncOnce(true);
  };
  doc?.addEventListener?.(AUDIO_MUTE_CHANGE_EVENT, onMuteChange);
  doc?.addEventListener?.(AUDIO_A11Y_CHANGE_EVENT, onA11yChange);

  const scheduleTick = (): void => {
    if (stopped || !win || typeof win.requestAnimationFrame !== 'function') return;
    if (doc?.visibilityState === 'hidden') return;
    rafId = win.requestAnimationFrame(() => {
      rafId = 0;
      if (stopped) return;
      syncOnce(false);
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
    syncOnce(false);
    if (!rafId) scheduleTick();
  };
  doc?.addEventListener?.('visibilitychange', onVisibilityChange);

  const unsubRing =
    app.onRingChange?.((next) => {
      if (stopped) return;
      currentSpec = next.spec;
      syncOnce(false);
    }) ?? null;

  syncOnce(true);
  scheduleTick();

  return {
    get open() {
      return ui ? ui.isOpen() : openState;
    },
    get state() {
      return state;
    },
    setOpen,
    toggleOpen,
    setMasterGain(gain: number) {
      commitState(updateAmbientMasterGain(state, gain));
    },
    setLayerGain(layerId: AmbientLayerId, gain: number) {
      commitState(updateAmbientLayer(state, layerId, { gain }));
    },
    toggleLayerSolo(layerId: AmbientLayerId) {
      commitState(updateAmbientLayer(state, layerId, { solo: !state.layers[layerId].solo }));
    },
    toggleLayerMute(layerId: AmbientLayerId) {
      commitState(updateAmbientLayer(state, layerId, { muted: !state.layers[layerId].muted }));
    },
    reset() {
      commitState(createDefaultAmbientMixerState());
    },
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
      win?.removeEventListener?.('keydown', onKeydown, true);
      doc?.removeEventListener?.('visibilitychange', onVisibilityChange);
      doc?.removeEventListener?.(AUDIO_MUTE_CHANGE_EVENT, onMuteChange);
      doc?.removeEventListener?.(AUDIO_A11Y_CHANGE_EVENT, onA11yChange);
      ui?.destroy();
    },
  };
}

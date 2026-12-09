// Lazy runtime controller for `?flags=ambient-mixer` (Ringworld Soundscape & Ambient Mixer, Refs #1844).
// Manages persisted 7-channel gains/presets, `#5106`-guarded `Shift+A` toggle, `?benchShot=1` skip,
// `arcward:ambient-mixer` CustomEvent broadcast, and clean idempotent `stop()`.
import { obs } from '@arcward/obs';
import type { App } from '../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import {
  AMBIENT_MIXER_EVENT,
  AMBIENT_MIXER_TOGGLE_KEY,
  type AmbientChannelId,
  type AmbientMixerSnapshot,
  type AmbientMixerState,
  type AmbientPresetId,
  applyAmbientPreset,
  computeAmbientSnapshot,
  createAmbientMixerState,
  loadAmbientMixerState,
  saveAmbientMixerState,
  setChannelGainDb,
  toggleChannelMute,
  toggleChannelSolo,
} from './state.ts';
import { type AmbientMixerUiHandle, createAmbientMixerUi } from './ui.ts';

export interface AmbientMixerController {
  readonly open: boolean;
  setOpen(open: boolean): void;
  toggleOpen(): boolean;
  setPreset(presetId: AmbientPresetId): AmbientMixerSnapshot;
  setChannelGainDb(id: AmbientChannelId, gainDb: number): AmbientMixerSnapshot;
  toggleMute(id: AmbientChannelId): AmbientMixerSnapshot;
  toggleSolo(id: AmbientChannelId): AmbientMixerSnapshot;
  reset(): AmbientMixerSnapshot;
  getSnapshot(): AmbientMixerSnapshot;
  stop(): void;
}

export interface AttachAmbientMixerOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
  readonly mountUi?: boolean;
  readonly initialOpen?: boolean;
}

function safeCall(fn: (() => void) | null | undefined): void {
  if (!fn) return;
  try {
    fn();
  } catch {
    // Isolate teardown throws so remaining listeners and DOM clean up.
  }
}

export function isBenchShotSearch(search: string | undefined): boolean {
  if (typeof search !== 'string' || !search) return false;
  return new URLSearchParams(search).get('benchShot') === '1';
}

/**
 * Guards `Shift+A` cleanly against unshifted `KeyA` (strafe left), IME composition,
 * Shadow DOM `composedPath()[0]`, editable controls, open modal dialogs (`[aria-modal="true"]:not([hidden])`),
 * and Clean View (`.aw-clean` / `.aw-ui.aw-clean`).
 */
export function shouldIgnoreAmbientMixerHotkey(
  e: KeyboardEvent,
  doc: Document | null | undefined,
): boolean {
  if (!e || !doc) return true;
  if (e.defaultPrevented || e.repeat || e.isComposing) return true;
  if (!e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return true;
  if (e.code !== AMBIENT_MIXER_TOGGLE_KEY) return true;

  const composed = typeof e.composedPath === 'function' ? e.composedPath() : [];
  const primary = composed.length > 0 ? composed[0] : null;
  if (
    isEditableKeyTarget(e.target) ||
    isEditableKeyTarget(primary) ||
    isEditableKeyTarget(doc.activeElement)
  ) {
    return true;
  }

  if (hasOpenModalDialog(doc)) return true;
  try {
    if (doc.querySelector?.('[aria-modal="true"]:not([hidden])') != null) return true;
    if (doc.querySelector?.('.aw-ui.aw-clean') != null) return true;
  } catch {
    return true;
  }
  if (doc.documentElement?.classList?.contains('aw-clean')) return true;
  return false;
}

/**
 * Attaches the `?flags=ambient-mixer` 7-channel acoustic mixer & `Shift+A` drawer to `app`.
 */
export function attachAmbientMixer(
  _app: Partial<Pick<App, 'spec' | 'address'>>,
  opts: AttachAmbientMixerOptions = {},
): AmbientMixerController {
  const doc = opts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = opts.win ?? doc?.defaultView ?? (typeof window !== 'undefined' ? window : undefined);
  let state: AmbientMixerState = loadAmbientMixerState(opts.storage);
  let snapshot: AmbientMixerSnapshot = computeAmbientSnapshot(state);

  if (isBenchShotSearch(win?.location?.search)) {
    return {
      get open() {
        return false;
      },
      setOpen() {},
      toggleOpen() {
        return false;
      },
      setPreset() {
        return snapshot;
      },
      setChannelGainDb() {
        return snapshot;
      },
      toggleMute() {
        return snapshot;
      },
      toggleSolo() {
        return snapshot;
      },
      reset() {
        return snapshot;
      },
      getSnapshot: () => snapshot,
      stop() {},
    };
  }

  let stopped = false;
  let open = opts.initialOpen ?? true;
  let ui: AmbientMixerUiHandle | null = null;

  const emitSnapshot = (): AmbientMixerSnapshot => {
    snapshot = computeAmbientSnapshot(state);
    ui?.update(snapshot);
    if (win && typeof win.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
      try {
        win.dispatchEvent(new CustomEvent(AMBIENT_MIXER_EVENT, { detail: snapshot }));
      } catch {
        // Ignore synthetic event failures in test stubs.
      }
    }
    return snapshot;
  };

  const commitState = (next: AmbientMixerState): AmbientMixerSnapshot => {
    state = next;
    saveAmbientMixerState(state, opts.storage);
    return emitSnapshot();
  };

  const setPreset = (presetId: AmbientPresetId): AmbientMixerSnapshot => {
    if (stopped) return snapshot;
    const next = applyAmbientPreset(presetId, state);
    obs.event('ambient_mixer.preset', { presetId });
    return commitState(next);
  };

  const updateGain = (id: AmbientChannelId, gainDb: number): AmbientMixerSnapshot => {
    if (stopped) return snapshot;
    return commitState(setChannelGainDb(state, id, gainDb));
  };

  const handleMute = (id: AmbientChannelId): AmbientMixerSnapshot => {
    if (stopped) return snapshot;
    return commitState(toggleChannelMute(state, id));
  };

  const handleSolo = (id: AmbientChannelId): AmbientMixerSnapshot => {
    if (stopped) return snapshot;
    return commitState(toggleChannelSolo(state, id));
  };

  const handleReset = (): AmbientMixerSnapshot => {
    if (stopped) return snapshot;
    obs.event('ambient_mixer.reset', {});
    return commitState(createAmbientMixerState('ringworld-natural'));
  };

  if (doc && opts.mountUi !== false) {
    ui = createAmbientMixerUi(doc, {
      onToggleOpen(nextOpen) {
        open = nextOpen;
        obs.event('ambient_mixer.toggle', { open: nextOpen });
      },
      onPreset(presetId) {
        setPreset(presetId);
      },
      onGainDb(id, gainDb) {
        updateGain(id, gainDb);
      },
      onMute(id) {
        handleMute(id);
      },
      onSolo(id) {
        handleSolo(id);
      },
      onReset() {
        handleReset();
      },
    });
    if (!open) {
      ui.setOpen(false);
    }
  }

  const onKeyDown = (e: KeyboardEvent): void => {
    if (stopped || !doc || e?.code !== AMBIENT_MIXER_TOGGLE_KEY) return;
    if (shouldIgnoreAmbientMixerHotkey(e, doc)) return;
    e.preventDefault();
    if (ui) {
      open = ui.toggleOpen();
    } else {
      open = !open;
    }
  };

  win?.addEventListener('keydown', onKeyDown);
  emitSnapshot();

  return {
    get open() {
      return open;
    },
    setOpen(next: boolean) {
      if (stopped) return;
      open = Boolean(next);
      ui?.setOpen(open);
    },
    toggleOpen() {
      if (stopped) return false;
      open = ui ? ui.toggleOpen() : !open;
      return open;
    },
    setPreset,
    setChannelGainDb: updateGain,
    toggleMute: handleMute,
    toggleSolo: handleSolo,
    reset: handleReset,
    getSnapshot: () => snapshot,
    stop() {
      if (stopped) return;
      stopped = true;
      safeCall(() => win?.removeEventListener('keydown', onKeyDown));
      safeCall(() => ui?.destroy());
      ui = null;
    },
  };
}

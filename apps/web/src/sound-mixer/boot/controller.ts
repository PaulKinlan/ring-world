// Interactive Live Soundscape & Acoustic Mixer controller assembly (`?flags=sound-mixer`).
import type { App } from '../../app.ts';
import {
  publishAudioMutePreference,
  readStoredAudioA11yPreferences,
  readStoredAudioMuted,
} from '../../audio/a11y-bridge.ts';
import {
  A11Y_SETTINGS_CHANGE_EVENT_NAME,
  type AcousticEnvironmentBadge,
  AUDIO_DIRECTOR_GLOBAL_KEY,
  type AudioDirectorBridgeLike,
  applyMixerToDirector,
  applySoundMixerPreset,
  classifyAcousticEnvironment,
  classifySoundMixerHabitatStatus,
  DEFAULT_SOUND_MIXER_STATE,
  extractDirectorTelemetry,
  formatSoundMixerSnapshotText,
  getSoundMixerPreset,
  loadSoundMixerState,
  normalizeSoundMixerState,
  resolveSoundMixerGeneratorSoundscape,
  SOUND_MIXER_EVENT,
  type SoundMixerChannelId,
  type SoundMixerEngineChip,
  type SoundMixerGeneratorSoundscape,
  type SoundMixerHabitatStatus,
  type SoundMixerPoseLike,
  type SoundMixerPresetId,
  type SoundMixerState,
  type StorageLike,
  saveSoundMixerState,
} from '../model.ts';
import { attachSoundMixerListeners } from './listeners.ts';
import { dispatchDocEvent, safeCall } from './styles.ts';
import type { AttachSoundMixerOptions, SoundMixerController } from './types.ts';
import {
  copySnapshotTextWithFallback,
  createSoundMixerDomRefs,
  mountSoundMixerDom,
  renderSoundMixerDom,
} from './ui.ts';

function defaultStorage(win: Window | null): StorageLike | null {
  try {
    return win?.localStorage ?? (typeof localStorage !== 'undefined' ? localStorage : null);
  } catch {
    return null;
  }
}

export function createSoundMixerController(
  app: App,
  opts: AttachSoundMixerOptions | null = {},
): SoundMixerController {
  const safeOpts: AttachSoundMixerOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const doc =
    Object.hasOwn(safeOpts, 'doc') && safeOpts.doc !== undefined
      ? safeOpts.doc
      : typeof document !== 'undefined'
        ? document
        : null;
  const win =
    Object.hasOwn(safeOpts, 'win') && safeOpts.win !== undefined
      ? safeOpts.win
      : typeof window !== 'undefined'
        ? window
        : null;
  const storage =
    Object.hasOwn(safeOpts, 'storage') && safeOpts.storage !== undefined
      ? safeOpts.storage
      : defaultStorage(win);
  const resolveDirector =
    Object.hasOwn(safeOpts, 'resolveDirector') && typeof safeOpts.resolveDirector === 'function'
      ? safeOpts.resolveDirector
      : () => {
          if (!win) return null;
          const hook = (win as unknown as Record<string, unknown>)[AUDIO_DIRECTOR_GLOBAL_KEY];
          return hook && typeof hook === 'object' ? (hook as AudioDirectorBridgeLike) : null;
        };
  const copyTextOpt =
    Object.hasOwn(safeOpts, 'copyText') && typeof safeOpts.copyText === 'function'
      ? safeOpts.copyText
      : undefined;
  const shouldMount =
    (Object.hasOwn(safeOpts, 'mountHud') ? safeOpts.mountHud !== false : true) && doc != null;
  const mountTrigger = Object.hasOwn(safeOpts, 'mountTrigger')
    ? safeOpts.mountTrigger !== false
    : true;

  let stopped = false;
  let expanded = false;
  let syncingDirector = false;
  let emittingA11y = false;
  let a11y = readStoredAudioA11yPreferences(storage);
  let emittingMute = false;
  let lastPose: SoundMixerPoseLike | null = (() => {
    try {
      return app.readLiveView?.()?.pos ?? app.readCurrentView?.()?.pos ?? null;
    } catch {
      return null;
    }
  })();
  let state: SoundMixerState = (() => {
    const loaded = loadSoundMixerState(storage);
    const canonicalMuted = readStoredAudioMuted(storage);
    return canonicalMuted && !loaded.muted
      ? normalizeSoundMixerState({ ...loaded, muted: true })
      : loaded;
  })();
  let habitatStatus: SoundMixerHabitatStatus = classifySoundMixerHabitatStatus(app.spec, lastPose);
  let env: AcousticEnvironmentBadge = classifyAcousticEnvironment(app.spec, lastPose);
  let generatorSoundscape: SoundMixerGeneratorSoundscape = resolveSoundMixerGeneratorSoundscape(
    app.spec,
    habitatStatus,
  );
  let lastDirectorStatus: Record<string, unknown> | null = (() => {
    try {
      const s = resolveDirector()?.getStatus?.();
      return s && typeof s === 'object' ? s : null;
    } catch {
      return null;
    }
  })();
  let liveAnnouncement = '';
  let copyResetTimer: ReturnType<typeof setTimeout> | null = null;

  const dom = createSoundMixerDomRefs();

  const readTelemetry = (): readonly SoundMixerEngineChip[] => {
    let status = lastDirectorStatus;
    if (!status) {
      try {
        const s = resolveDirector()?.getStatus?.();
        if (s && typeof s === 'object') status = s;
      } catch {
        // Ignore bridge getter errors.
      }
    }
    return extractDirectorTelemetry(status, state.muted);
  };

  const render = (): void => {
    if (stopped) return;
    renderSoundMixerDom(dom, {
      doc,
      win,
      expanded,
      state,
      env,
      habitatStatus,
      generatorSoundscape,
      telemetry: readTelemetry(),
      liveAnnouncement,
    });
  };

  const applyToDirector = (syncMuted: boolean): void => {
    if (syncingDirector) return;
    syncingDirector = true;
    try {
      applyMixerToDirector(state, resolveDirector(), { syncMuted, a11y });
    } finally {
      syncingDirector = false;
    }
  };

  const commitState = (
    next: SoundMixerState,
    syncA11yMono = false,
    broadcastMute = true,
  ): SoundMixerState => {
    if (stopped) return state;
    const prevMuted = state.muted;
    state = normalizeSoundMixerState(next);
    saveSoundMixerState(storage, state);
    applyToDirector(prevMuted !== state.muted);
    if (broadcastMute && prevMuted !== state.muted) {
      emittingMute = true;
      try {
        publishAudioMutePreference(state.muted, { doc, storage });
      } finally {
        emittingMute = false;
      }
    }
    if (syncA11yMono) {
      emittingA11y = true;
      try {
        dispatchDocEvent(doc, A11Y_SETTINGS_CHANGE_EVENT_NAME, { monoAudio: state.mono });
      } finally {
        emittingA11y = false;
      }
    }
    render();
    dispatchDocEvent(doc, SOUND_MIXER_EVENT, {
      expanded,
      state,
      environment: env,
      habitatStatus,
    });
    return state;
  };

  const applyPreset = (id: SoundMixerPresetId): SoundMixerState => {
    if (stopped) return state;
    const def = getSoundMixerPreset(id);
    if (!def) return state;
    liveAnnouncement = `Applied ${def.label} preset`;
    return commitState(applySoundMixerPreset(state, id));
  };

  const getMixSnapshotText = (): string =>
    formatSoundMixerSnapshotText({
      state,
      environment: env,
      habitatStatus,
      soundscape: generatorSoundscape,
      telemetry: readTelemetry(),
    });

  const copyMixSnapshot = async (): Promise<boolean> => {
    if (stopped) return false;
    const copied = await copySnapshotTextWithFallback(getMixSnapshotText(), doc, copyTextOpt);
    if (!stopped) {
      liveAnnouncement = copied
        ? 'Copied mix preset snapshot to clipboard.'
        : 'Unable to copy mix preset snapshot to clipboard.';
      if (dom.liveStatusEl) dom.liveStatusEl.textContent = liveAnnouncement;
      if (dom.copySnapshotBtn) {
        dom.copySnapshotBtn.textContent = copied ? 'Snapshot Copied' : 'Copy Failed';
        if (copyResetTimer !== null) clearTimeout(copyResetTimer);
        copyResetTimer = setTimeout(() => {
          copyResetTimer = null;
          if (!stopped && dom.copySnapshotBtn) {
            dom.copySnapshotBtn.textContent = 'Copy Mix Snapshot';
          }
        }, 1_800);
        (copyResetTimer as unknown as { unref?: () => void }).unref?.();
      }
    }
    return copied;
  };

  const setExpanded = (next: boolean): void => {
    if (stopped) return;
    expanded = Boolean(next);
    if (dom.panelEl) dom.panelEl.hidden = !expanded;
    if (dom.rootEl && !mountTrigger) dom.rootEl.hidden = !expanded;
    if (dom.pillBtn) dom.pillBtn.setAttribute('aria-expanded', String(expanded));
    dispatchDocEvent(doc, SOUND_MIXER_EVENT, {
      expanded,
      state,
      environment: env,
      habitatStatus,
    });
  };

  const toggleExpanded = (): boolean => {
    setExpanded(!expanded);
    return expanded;
  };

  let unmountDom: (() => void) | null = null;
  if (shouldMount && doc && typeof doc.createElement === 'function') {
    unmountDom = mountSoundMixerDom(dom, {
      doc,
      mountTrigger,
      getState: () => state,
      getEnvironment: () => env,
      getHabitatStatus: () => habitatStatus,
      readTelemetry,
      toggleExpanded,
      setExpanded,
      applyPreset,
      commitState,
      setLiveAnnouncement: (msg) => {
        liveAnnouncement = msg;
      },
      copyMixSnapshot,
    });
  }

  const refreshHabitatStatus = (emitOnChange: boolean): void => {
    const nextStatus = classifySoundMixerHabitatStatus(app.spec, lastPose);
    const nextEnv = classifyAcousticEnvironment(app.spec, lastPose);
    const nextSoundscape = resolveSoundMixerGeneratorSoundscape(app.spec, nextStatus);
    const changed =
      nextStatus.atmosphereMode !== habitatStatus.atmosphereMode ||
      nextStatus.stripKind !== habitatStatus.stripKind ||
      nextStatus.stripLabel !== habitatStatus.stripLabel ||
      nextEnv.kind !== env.kind ||
      nextEnv.detail !== env.detail ||
      nextSoundscape.generatorId !== generatorSoundscape.generatorId ||
      nextSoundscape.mutedReason !== generatorSoundscape.mutedReason;
    habitatStatus = nextStatus;
    env = nextEnv;
    generatorSoundscape = nextSoundscape;
    if (changed) {
      render();
      if (emitOnChange) {
        dispatchDocEvent(doc, SOUND_MIXER_EVENT, {
          expanded,
          state,
          environment: env,
          habitatStatus,
          soundscape: generatorSoundscape,
        });
      }
    }
  };

  const removeListeners = attachSoundMixerListeners({
    app,
    doc,
    win,
    storage,
    dom,
    isStopped: () => stopped,
    isExpanded: () => expanded,
    setExpanded,
    toggleExpanded,
    getState: () => state,
    setStateDirect: (next) => {
      state = next;
    },
    isEmittingA11y: () => emittingA11y,
    isEmittingMute: () => emittingMute,
    isSyncingDirector: () => syncingDirector,
    getA11y: () => a11y,
    setA11y: (next) => {
      a11y = next;
    },
    setLastDirectorStatus: (next) => {
      lastDirectorStatus = next;
    },
    setLastPose: (pose) => {
      lastPose = pose;
    },
    commitState,
    applyToDirector,
    render,
    refreshHabitatStatus,
    onRingReset: () => {
      try {
        lastPose = app.readLiveView?.()?.pos ?? app.readCurrentView?.()?.pos ?? null;
      } catch {
        lastPose = null;
      }
      habitatStatus = classifySoundMixerHabitatStatus(app.spec, lastPose);
      env = classifyAcousticEnvironment(app.spec, lastPose);
      generatorSoundscape = resolveSoundMixerGeneratorSoundscape(app.spec, habitatStatus);
      render();
      dispatchDocEvent(doc, SOUND_MIXER_EVENT, {
        expanded,
        state,
        environment: env,
        habitatStatus,
        soundscape: generatorSoundscape,
      });
    },
  });

  // Initial sync & render.
  applyToDirector(true);
  render();
  dispatchDocEvent(doc, SOUND_MIXER_EVENT, {
    expanded,
    state,
    environment: env,
    habitatStatus,
  });

  return {
    get expanded(): boolean {
      return expanded && !stopped;
    },
    getState: () => state,
    getEnvironment: () => env,
    getHabitatStatus: () => habitatStatus,
    getGeneratorSoundscape: () => generatorSoundscape,
    getTelemetry: () => readTelemetry(),
    getMixSnapshotText,
    copyMixSnapshot,
    setChannel(id: SoundMixerChannelId, value: number) {
      return commitState({ ...state, [id]: value });
    },
    applyPreset,
    setMono(mono: boolean) {
      return commitState({ ...state, mono: Boolean(mono) }, true);
    },
    setMuted(muted: boolean) {
      return commitState({ ...state, muted: Boolean(muted) });
    },
    resetDefaults() {
      return commitState({ ...DEFAULT_SOUND_MIXER_STATE }, true);
    },
    setExpanded,
    toggleExpanded,
    stop(): void {
      if (stopped) return;
      stopped = true;
      expanded = false;
      if (copyResetTimer !== null) {
        clearTimeout(copyResetTimer);
        copyResetTimer = null;
      }
      removeListeners();
      safeCall(unmountDom);
      unmountDom = null;
    },
  };
}

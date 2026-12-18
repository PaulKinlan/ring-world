// Event listeners (keyboard, a11y, mute sync, director status, sim pose, ring change) for `sound-mixer/boot.ts`.
import type { App } from '../../app.ts';
import {
  AUDIO_MUTE_CHANGE_EVENT,
  type AudioA11yPreferences,
  normalizeAudioA11yPreferences,
} from '../../audio/a11y-bridge.ts';
import { isCleanViewActive } from '../../keyboard-guards.ts';
import {
  A11Y_SETTINGS_CHANGE_EVENT_NAME,
  A11Y_SETTINGS_EVENT_NAME,
  AUDIO_DIRECTOR_STATUS_EVENT_NAME,
  isSoundMixerCleanViewActive,
  normalizeSoundMixerState,
  type SoundMixerPoseLike,
  type SoundMixerState,
  type StorageLike,
  saveSoundMixerState,
  shouldCloseSoundMixerOnEscape,
  shouldToggleSoundMixer,
} from '../model.ts';
import { safeCall } from './styles.ts';
import type { SoundMixerDomRefs } from './types.ts';

interface SoundMixerListenerDeps {
  readonly app: App;
  readonly doc: Document | null;
  readonly win: Window | null;
  readonly storage: StorageLike | null;
  readonly dom: SoundMixerDomRefs;
  readonly isStopped: () => boolean;
  readonly isExpanded: () => boolean;
  readonly setExpanded: (next: boolean) => void;
  readonly toggleExpanded: () => boolean;
  readonly getState: () => SoundMixerState;
  readonly setStateDirect: (next: SoundMixerState) => void;
  readonly isEmittingA11y: () => boolean;
  readonly isEmittingMute: () => boolean;
  readonly isSyncingDirector: () => boolean;
  readonly getA11y: () => AudioA11yPreferences;
  readonly setA11y: (next: AudioA11yPreferences) => void;
  readonly setLastDirectorStatus: (next: Record<string, unknown>) => void;
  readonly setLastPose: (pose: SoundMixerPoseLike | null) => void;
  readonly commitState: (
    next: SoundMixerState,
    syncA11yMono?: boolean,
    broadcastMute?: boolean,
  ) => SoundMixerState;
  readonly applyToDirector: (syncMuted: boolean) => void;
  readonly render: () => void;
  readonly refreshHabitatStatus: (emitOnChange: boolean) => void;
  readonly onRingReset: () => void;
}

export function attachSoundMixerListeners(deps: SoundMixerListenerDeps): () => void {
  const { app, doc, win, storage, dom } = deps;

  const onOpenSoundMixer = (ev: Event): void => {
    if (deps.isStopped()) return;
    ev.preventDefault?.();
    deps.toggleExpanded();
  };
  doc?.addEventListener?.('arcward:open-sound-mixer', onOpenSoundMixer);

  const onWindowKeyDown = (ev: Event): void => {
    if (deps.isStopped()) return;
    const keyEv = ev as KeyboardEvent;
    if (deps.isExpanded() && shouldCloseSoundMixerOnEscape(keyEv, doc, dom.rootEl)) {
      keyEv.preventDefault?.();
      keyEv.stopPropagation?.();
      deps.setExpanded(false);
      if (!isCleanViewActive(doc) && !isSoundMixerCleanViewActive(doc)) dom.pillBtn?.focus?.();
      return;
    }
    if (!shouldToggleSoundMixer(keyEv, doc)) return;
    keyEv.preventDefault?.();
    deps.toggleExpanded();
  };
  win?.addEventListener?.('keydown', onWindowKeyDown, true);

  const seenA11yEvents = new WeakSet<Event>();
  const onA11ySettings = (ev: Event): void => {
    if (deps.isStopped() || deps.isEmittingA11y() || seenA11yEvents.has(ev)) return;
    seenA11yEvents.add(ev);
    const rawDetail = (ev as CustomEvent<unknown> | undefined)?.detail;
    if (!rawDetail || typeof rawDetail !== 'object' || Array.isArray(rawDetail)) return;
    const detail = rawDetail as Record<string, unknown>;
    const rawPrefs = Object.hasOwn(detail, 'preferences') ? detail.preferences : undefined;
    const prev = deps.getA11y();
    const curState = deps.getState();
    const direct = normalizeAudioA11yPreferences(detail, { ...prev, monoAudio: curState.mono });
    const nextA11y = normalizeAudioA11yPreferences(rawPrefs, direct);
    deps.setA11y(nextA11y);
    if (nextA11y.monoAudio !== curState.mono) {
      deps.commitState({ ...curState, mono: nextA11y.monoAudio }, false);
    } else if (
      prev.ambienceGain !== nextA11y.ambienceGain ||
      prev.effectsGain !== nextA11y.effectsGain
    ) {
      deps.applyToDirector(false);
    }
  };
  doc?.addEventListener?.(A11Y_SETTINGS_EVENT_NAME, onA11ySettings, { passive: true });
  doc?.addEventListener?.(A11Y_SETTINGS_CHANGE_EVENT_NAME, onA11ySettings, { passive: true });
  if (win && win !== (doc as unknown)) {
    win.addEventListener?.(A11Y_SETTINGS_EVENT_NAME, onA11ySettings, { passive: true });
    win.addEventListener?.(A11Y_SETTINGS_CHANGE_EVENT_NAME, onA11ySettings, { passive: true });
  }

  const onGlobalMuteChange = (ev: Event): void => {
    if (deps.isStopped() || deps.isEmittingMute()) return;
    const detail = (ev as CustomEvent<{ muted?: unknown }> | undefined)?.detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
    if (!Object.hasOwn(detail, 'muted') || typeof detail.muted !== 'boolean') return;
    const curState = deps.getState();
    if (detail.muted === curState.muted) return;
    const next = normalizeSoundMixerState({ ...curState, muted: detail.muted });
    deps.setStateDirect(next);
    saveSoundMixerState(storage, next);
    deps.render();
  };
  doc?.addEventListener?.(AUDIO_MUTE_CHANGE_EVENT, onGlobalMuteChange, { passive: true });

  const seenStatusEvents = new WeakSet<Event>();
  const onDirectorStatus = (ev: Event): void => {
    if (deps.isStopped() || seenStatusEvents.has(ev)) return;
    seenStatusEvents.add(ev);
    const detail = (ev as CustomEvent<Record<string, unknown>> | undefined)?.detail;
    if (detail && typeof detail === 'object' && !Array.isArray(detail)) {
      deps.setLastDirectorStatus(detail);
    }
    if (deps.isSyncingDirector()) return;
    const curState = deps.getState();
    if (
      detail &&
      typeof detail === 'object' &&
      !Array.isArray(detail) &&
      Object.hasOwn(detail, 'muted') &&
      typeof detail.muted === 'boolean' &&
      detail.muted !== curState.muted
    ) {
      const next = normalizeSoundMixerState({ ...curState, muted: detail.muted });
      deps.setStateDirect(next);
      saveSoundMixerState(storage, next);
    }
    deps.applyToDirector(false);
    deps.render();
  };
  doc?.addEventListener?.(AUDIO_DIRECTOR_STATUS_EVENT_NAME, onDirectorStatus, { passive: true });
  if (win && win !== (doc as unknown)) {
    win.addEventListener?.(AUDIO_DIRECTOR_STATUS_EVENT_NAME, onDirectorStatus, { passive: true });
  }

  const offView = app.sim?.on('view', (m) => {
    if (deps.isStopped() || !m?.pos) return;
    deps.setLastPose(m.pos);
    deps.refreshHabitatStatus(true);
  });

  const offRing = app.onRingChange?.(() => {
    if (deps.isStopped()) return;
    deps.onRingReset();
  });

  return () => {
    safeCall(offView);
    safeCall(offRing);
    safeCall(() => doc?.removeEventListener?.('arcward:open-sound-mixer', onOpenSoundMixer));
    safeCall(() => win?.removeEventListener?.('keydown', onWindowKeyDown, true));
    safeCall(() => doc?.removeEventListener?.(A11Y_SETTINGS_EVENT_NAME, onA11ySettings));
    safeCall(() => doc?.removeEventListener?.(A11Y_SETTINGS_CHANGE_EVENT_NAME, onA11ySettings));
    safeCall(() => win?.removeEventListener?.(A11Y_SETTINGS_EVENT_NAME, onA11ySettings));
    safeCall(() => win?.removeEventListener?.(A11Y_SETTINGS_CHANGE_EVENT_NAME, onA11ySettings));
    safeCall(() => doc?.removeEventListener?.(AUDIO_MUTE_CHANGE_EVENT, onGlobalMuteChange));
    safeCall(() => doc?.removeEventListener?.(AUDIO_DIRECTOR_STATUS_EVENT_NAME, onDirectorStatus));
    safeCall(() => win?.removeEventListener?.(AUDIO_DIRECTOR_STATUS_EVENT_NAME, onDirectorStatus));
  };
}

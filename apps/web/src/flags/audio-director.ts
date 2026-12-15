// ?flags=audio-director (Concept Sweep Lens 3 #1c):
// Lazy-loaded unified AudioDirector + Ring-Seeded Generative Ambient Music Layer +
// AcousticCueBus WCAG directional captions bridge (`Alt+Shift+D` mute toggle).
// Strictly zero eager `@arcward/{audio,light,worldgen,ui,sim}` imports on bare `/`.
// #6564: Publishes `data-arcward-audio-director="on"` synchronously, unlocks the shared
// AudioContext inside the first user gesture, and defers `import('../audio-director/boot.ts')`
// until that gesture (or `Alt+Shift+D`, `sound-mixer`, or explicit open event).
import {
  AUDIO_UNLOCK_GESTURE_EVENTS,
  type AudioGestureUnlock,
  createAudioGestureUnlock,
  getAudioContextCtor,
} from '../audio/gesture-unlock.ts';
import type { AudioDirectorController } from '../audio-director/types.ts';
import { hasOpenModalDialog, isCleanViewActive, isEditableKeyTarget } from '../keyboard-guards.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';
import { mountLazyFlag } from '../skeleton/frame-yield.ts';
import { reportLazyImportError } from '../skeleton/stale-chunk.ts';

/** Canonical query flag matching `AUDIO_DIRECTOR_FLAG` in `@arcward/audio`. */
export const AUDIO_DIRECTOR_FLAG = 'audio-director';

/** Attribute published on `document.documentElement` while `audio-director` is active (#6305). */
export const AUDIO_DIRECTOR_ACTIVE_ATTR = 'data-arcward-audio-director';

const AUDIO_DIRECTOR_STATUS_EVENT_NAME = 'arcward:audio-director-status';
const OPEN_SOUND_MIXER_EVENT = 'arcward:open-sound-mixer';
const OPEN_AUDIO_DIRECTOR_EVENT = 'arcward:open-audio-director';
const MUTE_HOTKEY_CODE = 'KeyD';
const NO_ACTIVE_DOC = { activeElement: null } as unknown as Document;
let activeDirectorCount = 0;

function safeCall(fn: () => void): void {
  try {
    fn();
  } catch {
    // Ignore restricted/partial DOM environments cleanly.
  }
}

function isMuteHotkey(ev: KeyboardEvent, doc: Document | null): boolean {
  if (!ev || ev.defaultPrevented || ev.repeat || ev.isComposing || ev.keyCode === 229) return false;
  if (ev.code !== MUTE_HOTKEY_CODE || !ev.altKey || !ev.shiftKey || ev.ctrlKey || ev.metaKey) {
    return false;
  }
  let composedFirst: EventTarget | null = null;
  if (typeof ev.composedPath === 'function') {
    try {
      const path = ev.composedPath();
      if (Array.isArray(path) && path.length > 0) composedFirst = path[0] ?? null;
    } catch {
      composedFirst = null;
    }
  }
  if (
    isEditableKeyTarget(ev.target, NO_ACTIVE_DOC) ||
    isEditableKeyTarget(composedFirst, NO_ACTIVE_DOC) ||
    (doc && isEditableKeyTarget(doc.activeElement, NO_ACTIVE_DOC))
  ) {
    return false;
  }
  if (doc && (isCleanViewActive(doc) || hasOpenModalDialog(doc))) return false;
  return true;
}

function publishDirectorState(active: boolean): void {
  if (typeof document === 'undefined') return;
  try {
    if (active) {
      document.documentElement?.setAttribute?.(AUDIO_DIRECTOR_ACTIVE_ATTR, 'on');
    } else {
      document.documentElement?.removeAttribute?.(AUDIO_DIRECTOR_ACTIVE_ATTR);
      if (typeof CustomEvent === 'function') {
        document.dispatchEvent?.(
          new CustomEvent(AUDIO_DIRECTOR_STATUS_EVENT_NAME, { detail: { active: false } }),
        );
      }
    }
  } catch {
    // Ignore restricted/partial document environments cleanly.
  }
}

function safeObsError(err: unknown, source: string): void {
  reportLazyImportError(err, source);
}

const flag: FeatureFlag = {
  name: AUDIO_DIRECTOR_FLAG,
  task: 'feat-web-audio-director',
  hub: {
    label: 'Audio Director',
    milestone: 'other',
    description:
      'Adaptive soundscape director mixing biome, altitude, storm & habitat acoustics with WCAG captions (Alt+Shift+D).',
  },
  defaultEnabled: true,
  turnsOn:
    'Unified shared-context AudioDirector, ring-seeded generative ambient music blooms & WCAG AcousticCueBus captions (Alt+Shift+D mute)',
  apply(app) {
    let stopped = false;
    let loading = false;
    let listenersArmed = false;
    let earlyGesture = false;
    let pendingToggleMute = false;
    let heldSharedCtx = false;
    let gesture: AudioGestureUnlock | null = null;
    let ctrl: AudioDirectorController | null = null;
    activeDirectorCount += 1;
    publishDirectorState(true);

    const win = typeof window !== 'undefined' ? window : null;
    const doc = typeof document !== 'undefined' ? document : null;

    const releaseGestureHold = () => {
      const g = gesture;
      gesture = null;
      if (heldSharedCtx) {
        heldSharedCtx = false;
        safeCall(() => g?.releaseContext?.());
      }
      safeCall(() => g?.dispose());
    };

    const removeListeners = () => {
      if (!listenersArmed) return;
      listenersArmed = false;
      for (const type of AUDIO_UNLOCK_GESTURE_EVENTS) {
        safeCall(() => win?.removeEventListener(type, onFallbackGesture));
      }
      safeCall(() => win?.removeEventListener('keydown', onKeyDown));
      safeCall(() => doc?.removeEventListener(OPEN_SOUND_MIXER_EVENT, onOpenRequest));
      safeCall(() => doc?.removeEventListener(OPEN_AUDIO_DIRECTOR_EVENT, onOpenRequest));
    };

    const mountController = (
      attachAudioDirector: typeof import('../audio-director/boot.ts')['attachAudioDirector'],
    ) => {
      loading = false;
      removeListeners();
      if (stopped) {
        releaseGestureHold();
        return;
      }
      try {
        const mounted = attachAudioDirector(app, { initialGestureUnlocked: earlyGesture });
        ctrl = mounted;
        if (pendingToggleMute) {
          pendingToggleMute = false;
          safeCall(() => mounted.toggleMute());
        }
      } finally {
        // Release our temporary hold after attachAudioDirector borrows the shared AudioContext.
        releaseGestureHold();
      }
    };

    const armTriggers = () => {
      if (stopped || ctrl || listenersArmed) return;
      listenersArmed = true;
      for (const type of AUDIO_UNLOCK_GESTURE_EVENTS) {
        safeCall(() => win?.addEventListener(type, onFallbackGesture, { passive: true }));
      }
      safeCall(() => win?.addEventListener('keydown', onKeyDown));
      safeCall(() => doc?.addEventListener(OPEN_SOUND_MIXER_EVENT, onOpenRequest));
      safeCall(() => doc?.addEventListener(OPEN_AUDIO_DIRECTOR_EVENT, onOpenRequest));
      if (!gesture) {
        try {
          gesture = createAudioGestureUnlock('flag.audio-director');
          gesture.onUnlock(() => {
            if (stopped || ctrl) return;
            if (!heldSharedCtx) heldSharedCtx = gesture?.takeContext() != null;
            earlyGesture = true;
            loadDirector();
          });
        } catch {
          gesture = null;
        }
      }
    };

    function loadDirector(viaMountLazy = false) {
      if (stopped || loading || ctrl) return;
      loading = true;
      const onError = (err: unknown) => {
        loading = false;
        pendingToggleMute = false;
        releaseGestureHold();
        if (!stopped) {
          removeListeners();
          armTriggers();
          safeObsError(err, 'audio-director-flag');
        }
      };
      if (viaMountLazy) {
        mountLazyFlag(
          () => import('../audio-director/boot.ts'),
          ({ attachAudioDirector }) => mountController(attachAudioDirector),
          { isStopped: () => stopped, onError },
        );
      } else {
        void import('../audio-director/boot.ts')
          .then(({ attachAudioDirector }) => mountController(attachAudioDirector))
          .catch(onError);
      }
    }

    function onFallbackGesture() {
      if (stopped || ctrl) return;
      // When AudioContext is unavailable (e.g. headless stub hosts), gesture-unlock does not fire.
      if (typeof getAudioContextCtor() !== 'function') {
        earlyGesture = true;
        loadDirector();
      }
    }

    function onKeyDown(ev: Event) {
      if (stopped || ctrl) return;
      const ke = ev as KeyboardEvent;
      if (!isMuteHotkey(ke, doc)) return;
      ke.preventDefault?.();
      pendingToggleMute = !pendingToggleMute;
      loadDirector();
    }

    function onOpenRequest() {
      if (stopped || loading || ctrl) return;
      loadDirector();
    }

    armTriggers();
    if (Array.isArray(app?.flags) && app.flags.includes('sound-mixer')) {
      loadDirector(true);
    }

    return () => {
      if (stopped) return;
      stopped = true;
      activeDirectorCount = Math.max(0, activeDirectorCount - 1);
      removeListeners();
      releaseGestureHold();
      const active = ctrl;
      ctrl = null;
      try {
        active?.stop();
      } catch {
        // Isolate teardown errors.
      }
      if (activeDirectorCount === 0) {
        publishDirectorState(false);
      }
    };
  },
};

export default flag;

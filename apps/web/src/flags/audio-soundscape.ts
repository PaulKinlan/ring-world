// ?flags=audio-soundscape (docs/tasks/audio-soundscape.md, #1131, #1132): macro-space & living-world
// procedural soundscape behind an AudioWorklet (rim-wall shear, thin upper-slab air, cave
// reverb/drips, canyon cliff echo, spatial surf/rivers/waterfalls, living canopy & chorus, craft
// slipstream, shadow-edge stillness per docs/design/25-audio.md) paired with WCAG 2.2 AA
// directional captions (`docs/design/30-accessibility.md`). Starts AudioContext strictly on first
// user gesture (`docs/design/31-onboarding.md`) while keeping captions active regardless of mute.
import type { App, AppRingUpdate } from '../app.ts';
import {
  AUDIO_UNLOCK_GESTURE_EVENTS,
  createAudioGestureUnlock,
  getAudioContextCtor,
} from '../audio/gesture-unlock.ts';
import type { SoundscapeBootHandle } from '../audio/soundscape-boot.ts';
import { isExplicitFlag } from '../skeleton/explicit-flag.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';
import { mountLazyFlag } from '../skeleton/frame-yield.ts';
import { reportLazyImportError } from '../skeleton/stale-chunk.ts';

export type { SoundscapeAudioMath, SoundscapePoseInput } from '../audio/soundscape-params.ts';

/** Matches `AUDIO_SOUNDSCAPE_STATE_EVENT` in `audio/a11y-bridge.ts` (inlined for cold-boot diet, Refs #4765). */
export const SOUNDSCAPE_FLAG_STATE_EVENT = 'arcward:audio-soundscape-state';
/** Matches `AUDIO_SOUNDSCAPE_ACTIVE_ATTR` in `audio/a11y-bridge.ts` (inlined for cold-boot diet, Refs #4765). */
export const SOUNDSCAPE_FLAG_ACTIVE_ATTR = 'data-arcward-audio-soundscape';
/** Matches `AUDIO_SOUNDSCAPE_CONTROLS_ATTR` in `@arcward/ui` (inlined for cold-boot diet, #5224). */
export const SOUNDSCAPE_FLAG_CONTROLS_ATTR = 'data-arcward-audio-controls';
const AUDIO_CAPTIONS_STORAGE_KEY = 'arcward.ui.audioCaptions';
const AUDIO_CAPTIONS_CHANGE_EVENT = 'arcward:audio-captions-change';

let activeSoundscapeCount = 0;
let explicitSoundscapeCount = 0;

function safeCall(fn: (() => void) | undefined): void {
  if (typeof fn !== 'function') return;
  try {
    fn();
  } catch {
    // Isolate cleanup failures so all remaining listeners and audio resources release cleanly.
  }
}

function safeObsError(err: unknown, where: string): void {
  reportLazyImportError(err, where, { where });
}

function publishSoundscapeState(active: boolean, showControls: boolean): void {
  if (typeof document === 'undefined') return;
  try {
    if (active) {
      document.documentElement?.setAttribute(SOUNDSCAPE_FLAG_ACTIVE_ATTR, 'on');
      document.documentElement?.setAttribute(
        SOUNDSCAPE_FLAG_CONTROLS_ATTR,
        showControls ? 'on' : 'off',
      );
    } else {
      document.documentElement?.removeAttribute(SOUNDSCAPE_FLAG_ACTIVE_ATTR);
      document.documentElement?.removeAttribute(SOUNDSCAPE_FLAG_CONTROLS_ATTR);
    }
    if (typeof CustomEvent === 'function') {
      document.dispatchEvent(
        new CustomEvent(SOUNDSCAPE_FLAG_STATE_EVENT, { detail: { active, showControls } }),
      );
    }
  } catch {
    // Ignore restricted/partial document environments cleanly.
  }
}

function readStoredAudioCaptionsEnabled(): boolean {
  try {
    return (
      typeof window !== 'undefined' &&
      window.localStorage?.getItem(AUDIO_CAPTIONS_STORAGE_KEY) === 'on'
    );
  } catch {
    return false;
  }
}

const flag: FeatureFlag = {
  name: 'audio-soundscape',
  task: 'audio-soundscape',
  hub: {
    label: 'Audio Soundscape',
    milestone: 'm2-craft-audio',
    description: 'Slipstream wind, altitude hush, footsteps, hall reverb & directional captions.',
  },
  defaultEnabled: true,
  turnsOn:
    'procedural AudioWorklet rim shear, upper-slab air, cave & canyon acoustics, spatial water/waterfalls, living canopy/chorus, craft slipstream, shadow-edge stillness, and directional captions',
  apply(app: App) {
    if (typeof window === 'undefined') return undefined;

    let stopped = false;
    let bootRequested = false;
    let listenersArmed = false;
    let boot: SoundscapeBootHandle | undefined;
    let bufferedTimeS: number | undefined;
    let bufferedRepairedMask: number | undefined;
    let pendingRingUpdate: AppRingUpdate | undefined;

    const explicit = isExplicitFlag(app, 'audio-soundscape');
    const mountImmediately =
      explicit || isExplicitFlag(app, 'audio-captions') || readStoredAudioCaptionsEnabled();
    activeSoundscapeCount += 1;
    if (explicit) explicitSoundscapeCount += 1;
    publishSoundscapeState(true, explicitSoundscapeCount > 0);

    const win = typeof window !== 'undefined' ? window : null;
    const doc = typeof document !== 'undefined' ? document : null;
    const gesture = createAudioGestureUnlock('flag.audio-soundscape');

    const offView = app.sim?.on('view', (m) => {
      if (stopped || !m || !Number.isFinite(m.timeS)) return;
      if (boot) boot.onViewTime(m.timeS);
      else bufferedTimeS = m.timeS;
    });

    const offRepairs = app.sim?.on('artificialRepairs', (m) => {
      if (stopped || !m) return;
      const mask = m.repairedMask >>> 0;
      if (boot) boot.onRepairs(mask);
      else bufferedRepairedMask = mask;
    });

    const offRing = app.onRingChange?.((next) => {
      if (stopped) return;
      if (boot) boot.onRingChange(next);
      else pendingRingUpdate = next;
    });

    const removeWakeupListeners = () => {
      if (!listenersArmed) return;
      listenersArmed = false;
      for (const type of AUDIO_UNLOCK_GESTURE_EVENTS) {
        safeCall(() => win?.removeEventListener?.(type, onFallbackGesture));
      }
      safeCall(() => doc?.removeEventListener?.(AUDIO_CAPTIONS_CHANGE_EVENT, onCaptionsChange));
    };

    const onAttach = ({ attachAudioSoundscape }: typeof import('../audio/soundscape-boot.ts')) => {
      if (stopped) return;
      const handle = attachAudioSoundscape(app, gesture, {
        initialTimeS: bufferedTimeS,
        initialRepairedMask: bufferedRepairedMask,
      });
      boot = handle;
      if (pendingRingUpdate) {
        const next = pendingRingUpdate;
        pendingRingUpdate = undefined;
        handle.onRingChange(next);
      }
    };

    const onError = (err: unknown) => {
      if (!stopped) safeObsError(err, 'flag.audio-soundscape');
      safeCall(() => gesture.dispose());
    };

    function startBoot(viaMountLazy: boolean): void {
      if (stopped || bootRequested) return;
      bootRequested = true;
      removeWakeupListeners();
      if (viaMountLazy) {
        mountLazyFlag(() => import('../audio/soundscape-boot.ts'), onAttach, {
          isStopped: () => stopped,
          onError,
        });
      } else {
        void import('../audio/soundscape-boot.ts').then(onAttach).catch(onError);
      }
    }

    function onFallbackGesture(): void {
      if (stopped || bootRequested) return;
      if (typeof getAudioContextCtor() !== 'function') {
        startBoot(false);
      }
    }

    function onCaptionsChange(ev: Event): void {
      if (stopped || bootRequested) return;
      const detail = (ev as CustomEvent<{ enabled?: unknown }> | undefined)?.detail;
      if (detail?.enabled === true) {
        startBoot(false);
      }
    }

    if (mountImmediately) {
      startBoot(true);
    } else {
      listenersArmed = true;
      for (const type of AUDIO_UNLOCK_GESTURE_EVENTS) {
        safeCall(() => win?.addEventListener?.(type, onFallbackGesture, { passive: true }));
      }
      safeCall(() => doc?.addEventListener?.(AUDIO_CAPTIONS_CHANGE_EVENT, onCaptionsChange));
      safeCall(() => gesture.onUnlock(() => startBoot(false)));
    }

    return () => {
      if (stopped) return;
      stopped = true;
      removeWakeupListeners();
      activeSoundscapeCount = Math.max(0, activeSoundscapeCount - 1);
      if (explicit) explicitSoundscapeCount = Math.max(0, explicitSoundscapeCount - 1);
      if (activeSoundscapeCount === 0) {
        publishSoundscapeState(false, false);
      } else {
        publishSoundscapeState(true, explicitSoundscapeCount > 0);
      }
      safeCall(offRing);
      safeCall(offView);
      safeCall(offRepairs);
      const active = boot;
      boot = undefined;
      safeCall(() => active?.dispose());
      safeCall(() => gesture.dispose());
    };
  },
};

export default flag;

// ?flags=audio-stings (docs/design/25-audio.md, docs/design/30-accessibility.md, #1401):
// lazy zero-idle-CPU earned-moment & discovery audio stings seeded per ring (`discovery` on
// notable landmark discovery, `dawn` after a sustained night/shadow crossing, and `arch-reveal`
// once per ring on first high-ground upward gaze in daylight). Starts AudioContext strictly on
// first user gesture (`docs/design/31-onboarding.md`) and incurs minimal default cost when off.
import { obs } from '@arcward/obs';
import type { App, AppRingUpdate } from '../app.ts';
import {
  AUDIO_UNLOCK_GESTURE_EVENTS,
  createAudioGestureUnlock,
  getAudioContextCtor,
} from '../audio/gesture-unlock.ts';
import type { StingsBootHandle } from '../audio/stings-boot.ts';
import { isExplicitFlag } from '../skeleton/explicit-flag.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';
import { mountLazyFlag } from '../skeleton/frame-yield.ts';

/** DOM event dispatched on `document` whenever an earned sting or waypoint lock fires. */
export const AUDIO_STING_CAPTION_EVENT = 'arcward:audio-sting-caption';
const AUDIO_CAPTIONS_STORAGE_KEY = 'arcward.ui.audioCaptions';
const AUDIO_CAPTIONS_CHANGE_EVENT = 'arcward:audio-captions-change';

function safeCall(fn: (() => void) | undefined): void {
  if (typeof fn !== 'function') return;
  try {
    fn();
  } catch {
    // Isolate cleanup failures so all remaining listeners and audio resources release cleanly.
  }
}

function safeObsError(err: unknown, where: string): void {
  try {
    obs.error(err, { where });
  } catch {
    // Telemetry errors must never break flag teardown.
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
  name: 'audio-stings',
  task: 'audio-soundscape',
  hub: {
    label: 'Audio Stings',
    milestone: 'm2-craft-audio',
    description: 'Ring-seeded earned-moment stings for discovery, dawn & arch views.',
  },
  defaultEnabled: true,
  turnsOn:
    'ring-seeded procedural earned-moment stings (discovery, dawn after night, first high-ground arch view) with zero idle background CPU',
  apply(app: App) {
    if (typeof window === 'undefined') return undefined;

    let stopped = false;
    let bootRequested = false;
    let listenersArmed = false;
    let boot: StingsBootHandle | undefined;
    let bufferedTimeS: number | undefined;
    let bufferedRepairedMask: number | undefined;
    let pendingDiscovery = false;
    let pendingRingUpdate: AppRingUpdate | undefined;

    const mountImmediately =
      isExplicitFlag(app, 'audio-stings') ||
      isExplicitFlag(app, 'audio-captions') ||
      readStoredAudioCaptionsEnabled();
    const win = typeof window !== 'undefined' ? window : null;
    const doc = typeof document !== 'undefined' ? document : null;
    const gesture = createAudioGestureUnlock('flag.audio-stings');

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

    const offDiscovery = app.sim?.on('discovery', () => {
      if (stopped) return;
      if (boot) boot.onDiscovery();
      else {
        pendingDiscovery = true;
        startBoot(false);
      }
    });

    const offRing = app.onRingChange?.((next) => {
      if (stopped) return;
      if (boot) boot.onRingChange(next);
      else {
        pendingRingUpdate = next;
        pendingDiscovery = false;
      }
    });

    const removeWakeupListeners = () => {
      if (!listenersArmed) return;
      listenersArmed = false;
      for (const type of AUDIO_UNLOCK_GESTURE_EVENTS) {
        safeCall(() => win?.removeEventListener?.(type, onFallbackGesture));
      }
      safeCall(() => doc?.removeEventListener?.(AUDIO_CAPTIONS_CHANGE_EVENT, onCaptionsChange));
    };

    const onAttach = ({ attachAudioStings }: typeof import('../audio/stings-boot.ts')) => {
      if (stopped) return;
      const handle = attachAudioStings(app, gesture, {
        initialTimeS: bufferedTimeS,
        initialRepairedMask: bufferedRepairedMask,
      });
      boot = handle;
      if (pendingRingUpdate) {
        const next = pendingRingUpdate;
        pendingRingUpdate = undefined;
        handle.onRingChange(next);
      }
      if (pendingDiscovery) {
        pendingDiscovery = false;
        handle.onDiscovery();
      }
    };

    const onError = (err: unknown) => {
      if (!stopped) safeObsError(err, 'flag.audio-stings');
      safeCall(() => gesture.dispose());
    };

    function startBoot(viaMountLazy: boolean): void {
      if (stopped || bootRequested) return;
      bootRequested = true;
      removeWakeupListeners();
      if (viaMountLazy) {
        mountLazyFlag(() => import('../audio/stings-boot.ts'), onAttach, {
          isStopped: () => stopped,
          onError,
        });
      } else {
        void import('../audio/stings-boot.ts').then(onAttach).catch(onError);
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
      safeCall(offRing);
      safeCall(offDiscovery);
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

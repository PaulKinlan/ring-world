// ?flags=audio-stings (docs/design/25-audio.md, docs/design/30-accessibility.md, #1401):
// lazy zero-idle-CPU earned-moment & discovery audio stings seeded per ring (`discovery` on
// notable landmark discovery, `dawn` after a sustained night/shadow crossing, and `arch-reveal`
// once per ring on first high-ground upward gaze in daylight). Starts AudioContext strictly on
// first user gesture (`docs/design/31-onboarding.md`) and incurs minimal default cost when off.
import { obs } from '@arcward/obs';
import type { App, AppRingUpdate } from '../app.ts';
import { createAudioGestureUnlock } from '../audio/gesture-unlock.ts';
import type { StingsBootHandle } from '../audio/stings-boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';
import { mountLazyFlag } from '../skeleton/frame-yield.ts';

/** DOM event dispatched on `document` whenever an earned sting or waypoint lock fires. */
export const AUDIO_STING_CAPTION_EVENT = 'arcward:audio-sting-caption';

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
    let boot: StingsBootHandle | undefined;
    let bufferedTimeS: number | undefined;
    let bufferedRepairedMask: number | undefined;
    let pendingDiscovery = false;
    let pendingRingUpdate: AppRingUpdate | undefined;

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
      else pendingDiscovery = true;
    });

    const offRing = app.onRingChange?.((next) => {
      if (stopped) return;
      if (boot) boot.onRingChange(next);
      else {
        pendingRingUpdate = next;
        pendingDiscovery = false;
      }
    });

    mountLazyFlag(
      () => import('../audio/stings-boot.ts'),
      ({ attachAudioStings }) => {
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
      },
      {
        isStopped: () => stopped,
        onError: (err) => {
          if (!stopped) safeObsError(err, 'flag.audio-stings');
          safeCall(() => gesture.dispose());
        },
      },
    );

    return () => {
      if (stopped) return;
      stopped = true;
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

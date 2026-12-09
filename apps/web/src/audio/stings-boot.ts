// Lazy runtime for `?flags=audio-stings` (#1401).
// Split out of `apps/web/src/flags/audio-stings.ts` so earned-moment tracking and polling stay
// off the cold-boot `wire` chunk.
import type { StingCaptionEvent, StingKind, StingPlayer } from '@arcward/audio';
import { absS, type LightSample, type RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { RingContext } from '@arcward/worldgen';
import type { App, AppRingUpdate } from '../app.ts';
import { AUDIO_CAPTIONS_CUE_EVENT, subscribeAudioA11yPreferences } from './a11y-bridge.ts';
import type { AudioGestureUnlock } from './gesture-unlock.ts';
import {
  claimDiscoveryMoment,
  createEarnedMomentTracker,
  evaluateEarnedMoment,
} from './moments.ts';

/** DOM event dispatched on `document` whenever an earned sting or waypoint lock fires. */
export const AUDIO_STING_CAPTION_EVENT = 'arcward:audio-sting-caption';

const POLL_MS = 500;
const STING_UI_BASE_GAIN = 0.7;
const STING_MUSIC_BASE_GAIN = 0.65;

function clamp01(x: number): number {
  if (!(x > 0)) return 0;
  return Math.min(x, 1);
}

export interface StingsBootHandle {
  onViewTime(timeS: number): void;
  onRepairs(repairedMask: number): void;
  onDiscovery(): void;
  onRingChange(next: AppRingUpdate): void;
  dispose(): void;
}

export interface StingsBootInitialState {
  readonly initialTimeS?: number;
  readonly initialRepairedMask?: number;
}

export function attachAudioStings(
  app: App,
  gesture: AudioGestureUnlock,
  initial: StingsBootInitialState = {},
): StingsBootHandle {
  let disposed = false;
  let ctx: AudioContext | null = null;
  let player: StingPlayer | null = null;
  let timer: ReturnType<typeof setInterval> | undefined;

  let lastTimeS =
    initial.initialTimeS !== undefined && Number.isFinite(initial.initialTimeS)
      ? initial.initialTimeS
      : (() => {
          const cur = app.readCurrentView?.();
          return cur && Number.isFinite(cur.timeS) ? cur.timeS : 0;
        })();
  let hasSimTime = initial.initialTimeS !== undefined;
  let repairedMask = (initial.initialRepairedMask ?? 0) >>> 0;

  let audioMod: typeof import('@arcward/audio') | undefined;
  let lightMod: typeof import('@arcward/light') | undefined;
  let worldgenMod: typeof import('@arcward/worldgen') | undefined;
  let lightScratch: LightSample | undefined;
  let cachedSpec: RingSpec | undefined;
  let cachedWorldCtx: RingContext | null = null;
  let tracker = createEarnedMomentTracker();

  const a11ySub = subscribeAudioA11yPreferences((prefs) => {
    if (disposed || !player) return;
    player.setUiGain(STING_UI_BASE_GAIN * prefs.uiGain);
    player.setMusicGain(STING_MUSIC_BASE_GAIN * prefs.effectsGain);
    player.setMono(prefs.monoAudio);
  });

  const emitCaption = (ev: StingCaptionEvent) => {
    if (disposed || typeof document === 'undefined') return;
    document.dispatchEvent(
      new CustomEvent<StingCaptionEvent>(AUDIO_STING_CAPTION_EVENT, { detail: ev }),
    );
    document.dispatchEvent(
      new CustomEvent(AUDIO_CAPTIONS_CUE_EVENT, {
        detail: {
          kind: `sting-${ev.kind}`,
          label: ev.label,
          direction: 'center',
          pan: 0,
          intensity: ev.category === 'music' ? 0.85 : 0.55,
          tsMs: performance.now(),
        },
      }),
    );
  };

  const triggerMoment = (kind: StingKind) => {
    if (disposed) return;
    if (!audioMod) {
      void lazyModules
        .then(() => {
          if (!disposed && audioMod) triggerMoment(kind);
        })
        .catch(() => {});
      return;
    }
    // Keep WCAG captions active regardless of gesture unlock or muted channel gain.
    const caption = audioMod.formatStingCaption(kind);
    if (caption) emitCaption(caption);
    player?.play(kind);
  };

  const releaseAudio = () => {
    const active = player;
    player = null;
    active?.dispose();
    const closing = ctx;
    ctx = null;
    if (closing) void closing.close().catch(() => {});
  };

  const onViewTime = (timeS: number) => {
    if (disposed || !Number.isFinite(timeS)) return;
    lastTimeS = timeS;
    hasSimTime = true;
  };

  const onRepairs = (mask: number) => {
    if (disposed) return;
    repairedMask = mask >>> 0;
  };

  const onDiscovery = () => {
    if (disposed) return;
    if (claimDiscoveryMoment(tracker, performance.now())) {
      triggerMoment('discovery');
    }
  };

  const onRingChange = (next: AppRingUpdate) => {
    if (disposed) return;
    tracker = createEarnedMomentTracker();
    lastTimeS = Number.isFinite(next.timeS) ? next.timeS : 0;
    hasSimTime = true;
    repairedMask = 0;
    cachedSpec = undefined;
    cachedWorldCtx = null;
    if (next.spec) player?.setSeed(next.spec.seed);
  };

  const pollMoments = () => {
    if (disposed || !lightMod || !lightScratch) return;
    const spec = app.spec;
    if (!spec) return;
    const live = app.readLiveView();
    if (
      !live ||
      !Number.isFinite(live.pos.ts0) ||
      !Number.isFinite(live.pos.s) ||
      !Number.isFinite(live.pos.u) ||
      !Number.isFinite(live.pos.h)
    ) {
      return;
    }

    const curView = hasSimTime ? null : app.readCurrentView?.();
    const lightTimeS = curView && Number.isFinite(curView.timeS) ? curView.timeS : lastTimeS;
    lightMod.lightAtInto(spec, absS(live.pos), live.pos.u, lightTimeS, lightScratch, repairedMask);
    const sunVis = Number.isFinite(lightScratch.sunVisible) ? clamp01(lightScratch.sunVisible) : 1;
    const skyLit = Number.isFinite(lightScratch.skyLight) ? clamp01(lightScratch.skyLight) : 1;
    const daylight = clamp01(0.75 * sunVis + 0.25 * skyLit);

    let groundH = 0;
    if (worldgenMod) {
      if (cachedSpec !== spec) {
        cachedSpec = spec;
        try {
          cachedWorldCtx = worldgenMod.ringContext(spec);
        } catch {
          cachedWorldCtx = null;
        }
      }
      if (cachedWorldCtx) {
        try {
          const h = worldgenMod.heightAt(cachedWorldCtx, live.pos.ts0, live.pos.s, live.pos.u);
          if (Number.isFinite(h)) groundH = h;
        } catch {
          groundH = 0;
        }
      }
    }

    const pitchRad = Number.isFinite(live.look[1]) ? live.look[1] : 0;
    const moment = evaluateEarnedMoment(tracker, {
      daylight,
      aglM: Math.max(0, live.pos.h - groundH),
      groundH,
      pitchRad,
      nowMs: performance.now(),
    });
    if (moment) triggerMoment(moment);
  };

  const lazyModules = Promise.all([
    import('@arcward/audio'),
    import('@arcward/light'),
    import('@arcward/worldgen').catch(() => undefined),
  ]).then(([a, l, w]) => {
    if (disposed) return;
    audioMod = a;
    lightMod = l;
    worldgenMod = w;
    lightScratch = l.createLightSample();
    pollMoments();
    if (timer === undefined) {
      timer = setInterval(pollMoments, POLL_MS);
    }
  });
  lazyModules.catch((err: unknown) => {
    if (!disposed) obs.error(err, { where: 'flag.audio-stings.init' });
  });

  gesture.onUnlock(({ resumePromise }) => {
    if (disposed) return;
    const audioCtx = gesture.takeContext();
    if (!audioCtx) return;
    ctx = audioCtx;

    void Promise.all([lazyModules, resumePromise])
      .then(() => {
        if (disposed || !audioMod) {
          releaseAudio();
          return;
        }
        const a11y = a11ySub.get();
        player = audioMod.createStingPlayer(audioCtx, {
          seed: app.spec?.seed ?? 0x9e37_79b9,
          initialParams: {
            uiGain: STING_UI_BASE_GAIN * a11y.uiGain,
            musicGain: STING_MUSIC_BASE_GAIN * a11y.effectsGain,
            mono: a11y.monoAudio,
          },
        });
      })
      .catch((err: unknown) => {
        obs.error(err, { where: 'flag.audio-stings' });
        releaseAudio();
      });
  });

  return {
    onViewTime,
    onRepairs,
    onDiscovery,
    onRingChange,
    dispose() {
      disposed = true;
      if (timer !== undefined) {
        clearInterval(timer);
        timer = undefined;
      }
      cachedSpec = undefined;
      cachedWorldCtx = null;
      a11ySub.stop();
      releaseAudio();
    },
  };
}

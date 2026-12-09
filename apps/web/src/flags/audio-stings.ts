// ?flags=audio-stings (docs/design/25-audio.md, docs/design/30-accessibility.md, #1401):
// lazy zero-idle-CPU earned-moment & discovery audio stings seeded per ring (`discovery` on
// notable landmark discovery, `dawn` after a sustained night/shadow crossing, and `arch-reveal`
// once per ring on first high-ground upward gaze in daylight). Starts AudioContext strictly on
// first user gesture (`docs/design/31-onboarding.md`) and incurs 0 B default cost when flag off.
import type { StingCaptionEvent, StingKind, StingPlayer } from '@arcward/audio';
import { absS, type LightSample, type RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { RingContext } from '@arcward/worldgen';
import type { App } from '../app.ts';
import { AUDIO_CAPTIONS_CUE_EVENT, subscribeAudioA11yPreferences } from '../audio/a11y-bridge.ts';
import {
  claimDiscoveryMoment,
  createEarnedMomentTracker,
  evaluateEarnedMoment,
} from '../audio/moments.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

/** DOM event dispatched on `document` whenever an earned sting or waypoint lock fires. */
export const AUDIO_STING_CAPTION_EVENT = 'arcward:audio-sting-caption';

const POLL_MS = 500;
const STING_UI_BASE_GAIN = 0.7;
const STING_MUSIC_BASE_GAIN = 0.65;

function clamp01(x: number): number {
  if (!(x > 0)) return 0;
  return Math.min(x, 1);
}

const flag: FeatureFlag = {
  name: 'audio-stings',
  task: 'audio-soundscape',
  turnsOn:
    'ring-seeded procedural earned-moment stings (discovery, dawn after night, first high-ground arch view) with zero idle background CPU',
  apply(app: App) {
    if (typeof window === 'undefined') return undefined;

    let disposed = false;
    let unlocked = false;
    let ctx: AudioContext | null = null;
    let player: StingPlayer | null = null;
    let timer: ReturnType<typeof setInterval> | undefined;

    let lastTimeS = (() => {
      const cur = app.readCurrentView?.();
      return cur && Number.isFinite(cur.timeS) ? cur.timeS : 0;
    })();
    let hasSimTime = false;
    let repairedMask = 0;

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

    const removeListeners = () => {
      window.removeEventListener('pointerdown', onGesture);
      window.removeEventListener('keydown', onGesture);
    };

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

    const offView = app.sim?.on('view', (m) => {
      if (disposed || !Number.isFinite(m.timeS)) return;
      lastTimeS = m.timeS;
      hasSimTime = true;
    });

    const offRepairs = app.sim?.on('artificialRepairs', (m) => {
      if (disposed) return;
      repairedMask = m.repairedMask >>> 0;
    });

    const offDiscovery = app.sim?.on('discovery', () => {
      if (disposed) return;
      if (claimDiscoveryMoment(tracker, performance.now())) {
        triggerMoment('discovery');
      }
    });

    const offRing = app.onRingChange?.((next) => {
      if (disposed) return;
      tracker = createEarnedMomentTracker();
      lastTimeS = Number.isFinite(next.timeS) ? next.timeS : 0;
      hasSimTime = true;
      repairedMask = 0;
      cachedSpec = undefined;
      cachedWorldCtx = null;
      if (next.spec) player?.setSeed(next.spec.seed);
    });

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
      lightMod.lightAtInto(
        spec,
        absS(live.pos),
        live.pos.u,
        lightTimeS,
        lightScratch,
        repairedMask,
      );
      const sunVis = Number.isFinite(lightScratch.sunVisible)
        ? clamp01(lightScratch.sunVisible)
        : 1;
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

    const onGesture = () => {
      if (disposed || unlocked || typeof AudioContext === 'undefined') return;
      unlocked = true;
      removeListeners();
      let audioCtx: AudioContext;
      try {
        audioCtx = new AudioContext();
      } catch (err: unknown) {
        obs.error(err, { where: 'flag.audio-stings' });
        return;
      }
      ctx = audioCtx;
      const resumePromise = audioCtx.resume().catch(() => {});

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
    };

    window.addEventListener('pointerdown', onGesture, { passive: true });
    window.addEventListener('keydown', onGesture, { passive: true });

    return () => {
      disposed = true;
      if (timer !== undefined) {
        clearInterval(timer);
        timer = undefined;
      }
      offRing?.();
      offDiscovery?.();
      offView?.();
      offRepairs?.();
      cachedSpec = undefined;
      cachedWorldCtx = null;
      a11ySub.stop();
      removeListeners();
      releaseAudio();
    };
  },
};

export default flag;

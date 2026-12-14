// Lazy runtime for `?flags=audio-ambience` (docs/tasks/audio-ambience.md).
// Split out of `apps/web/src/flags/audio-ambience.ts` so the cold-boot `wire` bundle stays lean.
import type { AmbienceAudioHandle } from '@arcward/audio';
import { deltaPosS, type RingPos, TILE_BASE_M } from '@arcward/core';
import type { App } from '../app.ts';
import { reportLazyImportError } from '../skeleton/stale-chunk.ts';
import {
  AUDIO_SOUNDSCAPE_ACTIVE_ATTR,
  AUDIO_SOUNDSCAPE_STATE_EVENT,
  subscribeAudioA11yPreferences,
  subscribeAudioMutePreference,
} from './a11y-bridge.ts';
import { type AudioGestureUnlock, enqueueAudioPostUnlock } from './gesture-unlock.ts';
import { computeSlabThicknessM } from './slab.ts';

const POLL_MS = 100;
/** Subtle wind & shoreline bed when `audio-ambience` runs alone (`#5231`). */
export const AMBIENCE_BASE_VOLUME = 0.16;
/** Ducked wind/water volume when `audio-soundscape` is also active so layers do not double-stack (`#5231`). */
export const AMBIENCE_WITH_SOUNDSCAPE_VOLUME = 0.08;
const SHORE_RANGE_M = 18;
const SUBMERGE_DEPTH_M = 2;
const TELEPORT_POLL_M = 50_000;
const AUDIO_DIRECTOR_ACTIVE_ATTR = 'data-arcward-audio-director';
const AUDIO_DIRECTOR_STATUS_EVENT = 'arcward:audio-director-status';
const AUDIO_DIRECTOR_GLOBAL_KEY = '__arcwardAudioDirector';

function clamp01(x: number): number {
  if (!(x > 0)) return 0;
  return Math.min(x, 1);
}

function safeObsError(err: unknown, where: string): void {
  reportLazyImportError(err, where, { where });
}

function readAtmosphereDensity(spec: App['spec']): number {
  if (!spec) return 1;
  const raw = spec.atmosphere?.density;
  return typeof raw === 'number' && Number.isFinite(raw) ? Math.max(0, raw) : 0;
}

export function attachAudioAmbience(app: App, gesture: AudioGestureUnlock): () => void {
  let disposed = false;
  let ctx: AudioContext | null = null;
  let handle: AmbienceAudioHandle | null = null;
  let timer: ReturnType<typeof setInterval> | undefined;
  const prevPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  let hasPrev = false;
  let prevTimeMs = 0;
  const hasSoundscapeFlag = Array.isArray(app?.flags) && app.flags.includes('audio-soundscape');
  const hasDirectorFlag = Array.isArray(app?.flags) && app.flags.includes('audio-director');
  const readSoundscapeActive = (): boolean => {
    if (hasSoundscapeFlag) return true;
    try {
      return (
        typeof document !== 'undefined' &&
        document.documentElement?.getAttribute?.(AUDIO_SOUNDSCAPE_ACTIVE_ATTR) === 'on'
      );
    } catch {
      return false;
    }
  };
  const readDirectorActive = (): boolean => {
    if (hasDirectorFlag) return true;
    try {
      if (
        typeof document !== 'undefined' &&
        document.documentElement?.getAttribute?.(AUDIO_DIRECTOR_ACTIVE_ATTR) === 'on'
      ) {
        return true;
      }
    } catch {
      // Ignore restricted document attribute reads.
    }
    try {
      const globalCtrl = (
        globalThis as unknown as {
          __arcwardAudioDirector?: { getStatus?: () => { readonly active?: boolean } };
        }
      )[AUDIO_DIRECTOR_GLOBAL_KEY];
      return globalCtrl?.getStatus?.()?.active === true;
    } catch {
      return false;
    }
  };
  let soundscapeActive = readSoundscapeActive();
  let directorActive = readDirectorActive();
  const isSuppressedBySoundscapeAndDirector = () => soundscapeActive && directorActive;
  const effectiveBaseVolume = () =>
    isSuppressedBySoundscapeAndDirector()
      ? 0
      : soundscapeActive
        ? AMBIENCE_WITH_SOUNDSCAPE_VOLUME
        : AMBIENCE_BASE_VOLUME;

  const applyOutputVolume = () => {
    if (disposed || !handle) return;
    const prefs = a11ySub.get();
    const muteFactor = muteSub.get() ? 0 : 1;
    try {
      handle.setVolume(effectiveBaseVolume() * prefs.ambienceGain * muteFactor);
    } catch {
      // Ignore post-teardown handle errors.
    }
  };

  const onSoundscapeState = (ev: Event) => {
    if (disposed) return;
    const detail = (ev as CustomEvent<{ active?: unknown }>).detail;
    const next =
      hasSoundscapeFlag ||
      (detail && typeof detail === 'object' && Object.hasOwn(detail, 'active')
        ? detail.active === true
        : readSoundscapeActive());
    if (next === soundscapeActive) return;
    soundscapeActive = next;
    applyOutputVolume();
  };
  const onDirectorStatus = (ev: Event) => {
    if (disposed) return;
    const detail = (ev as CustomEvent<{ active?: unknown }> | undefined)?.detail;
    const next =
      hasDirectorFlag ||
      (detail && typeof detail === 'object' && Object.hasOwn(detail, 'active')
        ? detail.active === true
        : readDirectorActive());
    if (next === directorActive) return;
    directorActive = next;
    applyOutputVolume();
  };
  try {
    if (typeof document !== 'undefined') {
      document.addEventListener?.(AUDIO_SOUNDSCAPE_STATE_EVENT, onSoundscapeState);
      document.addEventListener?.(AUDIO_DIRECTOR_STATUS_EVENT, onDirectorStatus);
    }
  } catch {
    // Ignore restricted document environments cleanly.
  }

  const a11ySub = subscribeAudioA11yPreferences((prefs) => {
    if (disposed || !handle) return;
    applyOutputVolume();
    try {
      handle.setParams({ mono: prefs.monoAudio });
    } catch {
      // Ignore post-teardown handle errors.
    }
  });

  const muteSub = subscribeAudioMutePreference(() => {
    if (disposed) return;
    applyOutputVolume();
  });

  const releaseAudio = () => {
    if (timer !== undefined) {
      clearInterval(timer);
      timer = undefined;
    }
    const active = handle;
    handle = null;
    try {
      active?.stop();
    } catch {
      // Ignore handle teardown errors.
    }
    const closing = ctx;
    ctx = null;
    if (closing) {
      // Close in the same tick as dispose so the device is released at once;
      // a throwing or non-promise close() must not break teardown.
      try {
        void Promise.resolve(closing.close()).catch(() => {});
      } catch {
        // Ignore synchronous close() errors on teardown.
      }
    }
  };

  const updateFromPose = (
    defaultAirThicknessM: number,
    windStrengthFn: (h: number, speedMps: number) => number,
    airDensityScaleFn: (airDensity: number, h: number, airThicknessM: number) => number,
  ) => {
    if (disposed || !handle) return;
    if (typeof document !== 'undefined' && document.hidden) return;
    // Retain the last valid parameters on contended/unavailable seqlock reads instead of
    // overwriting altitude-attenuated density with surface density.
    let live: ReturnType<App['readLiveView']>;
    try {
      live = app.readLiveView();
    } catch {
      return;
    }
    if (
      !live?.pos ||
      !Number.isFinite(live.pos.ts0) ||
      !Number.isFinite(live.pos.s) ||
      !Number.isFinite(live.pos.u) ||
      !Number.isFinite(live.pos.h)
    ) {
      return;
    }

    const spec = app.spec;
    const density = readAtmosphereDensity(spec);
    const airThicknessM = computeSlabThicknessM(spec, defaultAirThicknessM);
    const now = performance.now();
    let speedMps = 0;
    if (hasPrev && now > prevTimeMs) {
      const dtS = (now - prevTimeMs) / 1000;
      const dS =
        spec && Number.isFinite(spec.circumferenceM) && spec.circumferenceM > 0
          ? deltaPosS(prevPos, live.pos, spec.circumferenceM)
          : (live.pos.ts0 - prevPos.ts0) * TILE_BASE_M + (live.pos.s - prevPos.s);
      const dU = live.pos.u - prevPos.u;
      const dH = live.pos.h - prevPos.h;
      const dist = Number.isFinite(dS) ? Math.hypot(dS, dU, dH) : Number.POSITIVE_INFINITY;
      if (Number.isFinite(dist) && dist < TELEPORT_POLL_M && dtS > 0.005) speedMps = dist / dtS;
    }
    prevPos.ts0 = live.pos.ts0;
    prevPos.s = live.pos.s;
    prevPos.u = live.pos.u;
    prevPos.h = live.pos.h;
    hasPrev = true;
    prevTimeMs = now;

    const h = live.pos.h;
    const hasOcean = (spec?.oceanFraction ?? 0) > 0;
    const submerged = hasOcean && h < 0 ? clamp01(-h / SUBMERGE_DEPTH_M) : 0;
    const shore = hasOcean ? clamp01(1 - Math.abs(h) / SHORE_RANGE_M) : 0;
    const waterProximity = Math.max(submerged, shore);
    // With view = null the worklet evaluates airDensityScale at heightM = 0 (sqrt(airDensity)),
    // so squaring reproduces the exact altitude density envelope without exposing the view buffer.
    const rawScale = airDensityScaleFn(density, h, airThicknessM);
    const effectiveScale = Number.isFinite(rawScale) ? Math.max(0, rawScale) : 0;
    const rawWind = windStrengthFn(h, speedMps);
    try {
      handle.setWindOverride(Number.isFinite(rawWind) ? clamp01(rawWind) : 0);
      handle.setParams({
        airDensity: effectiveScale * effectiveScale,
        airThicknessM,
        submerged,
        waterProximity,
        waterFlow: 0.25,
      });
    } catch {
      // Ignore post-teardown handle errors.
    }
  };

  let offRingChange: (() => void) | undefined;
  try {
    offRingChange = app.onRingChange?.(() => {
      hasPrev = false;
    });
  } catch {
    offRingChange = undefined;
  }

  gesture.onUnlock(({ resumePromise }) => {
    if (disposed) return;
    const audioCtx = gesture.takeContext();
    if (!audioCtx) return;
    ctx = audioCtx;

    void Promise.all([import('./ambience-audio-shim.ts'), resumePromise])
      .then(
        async ([
          { DEFAULT_AIR_THICKNESS_M, airDensityScale, startAmbienceAudio, windStrength },
        ]) => {
          if (disposed) {
            releaseAudio();
            return;
          }
          const spec = app.spec;
          const density = readAtmosphereDensity(spec);
          const airThicknessM = computeSlabThicknessM(spec, DEFAULT_AIR_THICKNESS_M);
          let live: ReturnType<App['readLiveView']> = null;
          try {
            live = app.readLiveView();
          } catch {
            live = null;
          }
          const initialH = live?.pos && Number.isFinite(live.pos.h) ? live.pos.h : 0;
          const rawInitialScale = airDensityScale(density, initialH, airThicknessM);
          const initialScale = Number.isFinite(rawInitialScale) ? Math.max(0, rawInitialScale) : 0;
          // App does not expose the raw ViewSnapshot SAB, so pose is polled gently at 10 Hz.
          const a11y = a11ySub.get();
          const muteFactor = muteSub.get() ? 0 : 1;
          const startWorklet = async () => {
            if (disposed || isSuppressedBySoundscapeAndDirector()) {
              releaseAudio();
              return;
            }
            const active = startAmbienceAudio(audioCtx, null, {
              volume: effectiveBaseVolume() * a11y.ambienceGain * muteFactor,
              seed: spec?.seed ?? 0x9e37_79b9,
              initialParams: {
                airDensity: initialScale * initialScale,
                airThicknessM,
                mono: a11y.monoAudio,
              },
            });
            handle = active;
            try {
              await active.ready;
            } catch {
              // startAmbienceAudio already forwards startup failures to obs.error; release resources
              // immediately and avoid starting the polling loop on a dead handle.
              releaseAudio();
              return;
            }
            if (disposed) {
              releaseAudio();
              return;
            }
            updateFromPose(DEFAULT_AIR_THICKNESS_M, windStrength, airDensityScale);
            timer = setInterval(
              () => updateFromPose(DEFAULT_AIR_THICKNESS_M, windStrength, airDensityScale),
              POLL_MS,
            );
            (timer as unknown as { unref?: () => void }).unref?.();
          };
          if (typeof AudioWorkletNode === 'function') {
            enqueueAudioPostUnlock(
              () => {
                void startWorklet();
              },
              { isDisposed: () => disposed },
            );
          } else {
            await startWorklet();
          }
        },
      )
      .catch((err: unknown) => {
        safeObsError(err, 'flag.audio-ambience');
        releaseAudio();
      });
  });

  return () => {
    disposed = true;
    try {
      offRingChange?.();
    } catch {
      // Ignore ring listener cleanup errors.
    }
    try {
      if (typeof document !== 'undefined') {
        document.removeEventListener?.(AUDIO_SOUNDSCAPE_STATE_EVENT, onSoundscapeState);
        document.removeEventListener?.(AUDIO_DIRECTOR_STATUS_EVENT, onDirectorStatus);
      }
    } catch {
      // Ignore soundscape state cleanup errors.
    }
    a11ySub.stop();
    muteSub.stop();
    releaseAudio();
  };
}

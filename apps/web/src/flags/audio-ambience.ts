// audio-ambience (docs/tasks/audio-ambience.md): procedural wind, thin-air fade, shelter and
// submersion muffling, and shoreline water ambience in an AudioWorklet behind
// `?flags=audio-ambience`. Starts strictly on the first user gesture (docs/design/31-onboarding.md)
// and leaves default page audio unchanged when the flag is absent.
import type { AmbienceAudioHandle } from '@arcward/audio';
import { deltaPosS, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { App } from '../app.ts';
import { subscribeAudioA11yPreferences } from '../audio/a11y-bridge.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

const POLL_MS = 100;
const AMBIENCE_BASE_VOLUME = 0.6;
const SHORE_RANGE_M = 18;
const SUBMERGE_DEPTH_M = 2;
const TELEPORT_POLL_M = 50_000;

function clamp01(x: number): number {
  if (!(x > 0)) return 0;
  return Math.min(x, 1);
}

/**
 * Matches `ringAirThicknessM` in `packages/render/src/sky/geometry.ts` (not re-exported from
 * `@arcward/render`'s public root): scales as `1 / g`, capped to `95%` of `rimWallHeightM`, and
 * returns `0` for vacuum atmospheres (`density <= 0`).
 */
export function computeSlabThicknessM(
  spec: Pick<RingSpec, 'atmosphere' | 'gravityG' | 'rimWallHeightM'> | undefined,
  airThickness1GM: number,
): number {
  const baseAir = Number.isFinite(airThickness1GM) && airThickness1GM > 0 ? airThickness1GM : 0;
  if (!spec) return baseAir;
  if (!Number.isFinite(spec.atmosphere.density) || !(spec.atmosphere.density > 0)) return 0;
  const g = Number.isFinite(spec.gravityG) ? Math.max(0.1, spec.gravityG) : 1;
  const ideal = baseAir / g;
  const rimCap = Number.isFinite(spec.rimWallHeightM)
    ? Math.max(100, spec.rimWallHeightM * 0.95)
    : ideal;
  return Math.min(ideal, rimCap);
}

const flag: FeatureFlag = {
  name: 'audio-ambience',
  task: 'audio-ambience',
  turnsOn:
    'procedural AudioWorklet wind, thin-air attenuation, submersion muffling, and shoreline water ambience',
  apply(app: App) {
    if (typeof window === 'undefined' || typeof AudioContext === 'undefined') return undefined;

    let disposed = false;
    let started = false;
    let ctx: AudioContext | null = null;
    let handle: AmbienceAudioHandle | null = null;
    let timer: ReturnType<typeof setInterval> | undefined;
    const prevPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
    let hasPrev = false;
    let prevTimeMs = 0;

    const a11ySub = subscribeAudioA11yPreferences((prefs) => {
      if (disposed || !handle) return;
      handle.setVolume(AMBIENCE_BASE_VOLUME * prefs.ambienceGain);
      handle.setParams({ mono: prefs.monoAudio });
    });

    const removeListeners = () => {
      window.removeEventListener('pointerdown', onGesture);
      window.removeEventListener('keydown', onGesture);
    };

    const releaseAudio = () => {
      if (timer !== undefined) {
        clearInterval(timer);
        timer = undefined;
      }
      const active = handle;
      handle = null;
      active?.stop();
      const closing = ctx;
      ctx = null;
      if (closing) void closing.close().catch(() => {});
    };

    const updateFromPose = (
      defaultAirThicknessM: number,
      windStrengthFn: (h: number, speedMps: number) => number,
      airDensityScaleFn: (airDensity: number, h: number, airThicknessM: number) => number,
    ) => {
      if (disposed || !handle) return;
      // Retain the last valid parameters on contended/unavailable seqlock reads instead of
      // overwriting altitude-attenuated density with surface density.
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

      const spec = app.spec;
      const density = spec
        ? Number.isFinite(spec.atmosphere.density)
          ? Math.max(0, spec.atmosphere.density)
          : 0
        : 1;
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
        const dist = Math.hypot(dS, dU, dH);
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
      handle.setWindOverride(Number.isFinite(rawWind) ? clamp01(rawWind) : 0);
      handle.setParams({
        airDensity: effectiveScale * effectiveScale,
        airThicknessM,
        submerged,
        waterProximity,
        waterFlow: 0.25,
      });
    };

    const onGesture = () => {
      if (disposed || started) return;
      started = true;
      removeListeners();
      // Create and resume AudioContext synchronously inside the user gesture activation turn so
      // gesture-strict browsers (e.g. Safari) unlock playback while the DSP chunk loads lazily.
      let audioCtx: AudioContext;
      try {
        audioCtx = new AudioContext();
      } catch (err: unknown) {
        obs.error(err, { where: 'flag.audio-ambience' });
        return;
      }
      ctx = audioCtx;
      const resumePromise = audioCtx.resume().catch(() => {});

      void Promise.all([import('@arcward/audio'), resumePromise])
        .then(
          async ([
            { DEFAULT_AIR_THICKNESS_M, airDensityScale, startAmbienceAudio, windStrength },
          ]) => {
            if (disposed) {
              releaseAudio();
              return;
            }
            const spec = app.spec;
            const density = spec
              ? Number.isFinite(spec.atmosphere.density)
                ? Math.max(0, spec.atmosphere.density)
                : 0
              : 1;
            const airThicknessM = computeSlabThicknessM(spec, DEFAULT_AIR_THICKNESS_M);
            const live = app.readLiveView();
            const initialH = live && Number.isFinite(live.pos.h) ? live.pos.h : 0;
            const rawInitialScale = airDensityScale(density, initialH, airThicknessM);
            const initialScale = Number.isFinite(rawInitialScale)
              ? Math.max(0, rawInitialScale)
              : 0;
            // App does not expose the raw ViewSnapshot SAB, so pose is polled gently at 10 Hz.
            const a11y = a11ySub.get();
            const active = startAmbienceAudio(audioCtx, null, {
              volume: AMBIENCE_BASE_VOLUME * a11y.ambienceGain,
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
          },
        )
        .catch((err: unknown) => {
          obs.error(err, { where: 'flag.audio-ambience' });
          releaseAudio();
        });
    };

    const offRingChange = app.onRingChange?.(() => {
      hasPrev = false;
    });

    window.addEventListener('pointerdown', onGesture, { passive: true });
    window.addEventListener('keydown', onGesture, { passive: true });

    return () => {
      disposed = true;
      offRingChange?.();
      a11ySub.stop();
      removeListeners();
      releaseAudio();
    };
  },
};

export default flag;

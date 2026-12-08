// audio-ambience (docs/tasks/audio-ambience.md): procedural wind, thin-air fade, shelter and
// submersion muffling, and shoreline water ambience in an AudioWorklet behind
// `?flags=audio-ambience`. Starts strictly on the first user gesture (docs/design/31-onboarding.md)
// and leaves default page audio unchanged when the flag is absent.
import type { AmbienceAudioHandle } from '@arcward/audio';
import { type RingPos, TILE_BASE_M } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { App } from '../app.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

const POLL_MS = 100;
const SHORE_RANGE_M = 18;
const SUBMERGE_DEPTH_M = 2;

function clamp01(x: number): number {
  if (!(x > 0)) return 0;
  return Math.min(x, 1);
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

    const removeListeners = () => {
      window.removeEventListener('pointerdown', onGesture);
      window.removeEventListener('keydown', onGesture);
    };

    const updateFromPose = (
      windStrengthFn: (h: number, speedMps: number) => number,
      airDensityScaleFn: (airDensity: number, h: number, airThicknessM: number) => number,
    ) => {
      if (disposed || !handle) return;
      const spec = app.spec;
      const density = spec ? Math.max(0, spec.atmosphere.density) : 1;
      const airThicknessM = density > 0 ? 30_000 : 0;
      const live = app.readLiveView();
      if (!live) {
        handle.setParams({ airDensity: density, airThicknessM });
        return;
      }
      const now = performance.now();
      let speedMps = 0;
      if (hasPrev && now > prevTimeMs) {
        const dtS = (now - prevTimeMs) / 1000;
        const dTs = (live.pos.ts0 - prevPos.ts0) * TILE_BASE_M;
        const dS = dTs + (live.pos.s - prevPos.s);
        const dU = live.pos.u - prevPos.u;
        const dH = live.pos.h - prevPos.h;
        const dist = Math.hypot(dS, dU, dH);
        if (dist < 1000 && dtS > 0.005) speedMps = dist / dtS;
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
      const effectiveScale = airDensityScaleFn(density, h, airThicknessM);
      handle.setWindOverride(windStrengthFn(h, speedMps));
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
      // Keep the AudioWorklet module and DSP graph off the default page bundle via dynamic import.
      void import('@arcward/audio')
        .then(async ({ airDensityScale, startAmbienceAudio, windStrength }) => {
          if (disposed) return;
          const audioCtx = new AudioContext();
          ctx = audioCtx;
          await audioCtx.resume().catch(() => {});
          if (disposed) {
            await audioCtx.close().catch(() => {});
            return;
          }
          const spec = app.spec;
          const density = spec ? Math.max(0, spec.atmosphere.density) : 1;
          // App does not expose the raw ViewSnapshot SAB, so pose is polled gently at 10 Hz.
          handle = startAmbienceAudio(audioCtx, null, {
            seed: spec?.seed ?? 0x9e37_79b9,
            initialParams: {
              airDensity: density,
              airThicknessM: density > 0 ? 30_000 : 0,
            },
          });
          await handle.ready.catch(() => {});
          if (disposed) return;
          updateFromPose(windStrength, airDensityScale);
          timer = setInterval(() => updateFromPose(windStrength, airDensityScale), POLL_MS);
        })
        .catch((err: unknown) => {
          obs.error(err, { where: 'flag.audio-ambience' });
        });
    };

    window.addEventListener('pointerdown', onGesture, { passive: true });
    window.addEventListener('keydown', onGesture, { passive: true });

    return () => {
      disposed = true;
      removeListeners();
      if (timer !== undefined) clearInterval(timer);
      handle?.stop();
      handle = null;
      const closing = ctx;
      ctx = null;
      if (closing) void closing.close().catch(() => {});
    };
  },
};

export default flag;

// ?flags=audio-soundscape (docs/tasks/audio-soundscape.md, #1131, #1132): macro-space & living-world
// procedural soundscape behind an AudioWorklet (rim-wall shear, thin upper-slab air, cave
// reverb/drips, canyon cliff echo, spatial surf/rivers/waterfalls, living canopy & chorus, craft
// slipstream, shadow-edge stillness per docs/design/25-audio.md) paired with WCAG 2.2 AA
// directional captions (`docs/design/30-accessibility.md`). Starts AudioContext strictly on first
// user gesture (`docs/design/31-onboarding.md`) while keeping captions active regardless of mute.
import type {
  FootstepAudioHandle,
  FootstepCadenceState,
  SoundscapeAudioHandle,
  SoundscapeCueTracker,
  SoundscapeParams,
} from '@arcward/audio';
import {
  absS,
  type CraftTelemetry,
  deltaPosS,
  type LightSample,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { obs } from '@arcward/obs';
import type { App } from '../app.ts';
import { subscribeAudioA11yPreferences } from '../audio/a11y-bridge.ts';
import {
  type BuildersHallQueries,
  computeBuildersHallResonance,
  createBuildersHallCache,
  createWorldgenBuildersHallQueries,
  type WorldgenBuildersHallModule,
} from '../audio/builders-hall.ts';
import {
  type AcousticWorldQueries,
  createWorldgenAcousticQueries,
  probeWorldAcoustics,
  type WorldAcousticProbe,
  type WorldgenAcousticModule,
} from '../audio/world-probe.ts';
import { readLatestCraftTelemetry } from '../craft/bridge.ts';
import { resolveCraftSoundscape } from '../craft/soundscape-bridge.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';
import { computeSlabThicknessM } from './audio-ambience.ts';

const POLL_MS = 100;
const SOUNDSCAPE_BASE_VOLUME = 0.6;
const FOOTSTEP_BASE_VOLUME = 0.55;
const SHORE_RANGE_M = 18;
const SUBMERGE_DEPTH_M = 2;
/** Distances larger than this in one 100 ms poll are treated as teleports/ring jumps, not speed. */
const TELEPORT_POLL_M = 50_000;
/** Maximum height above terrain (eye height + step clearance) still considered grounded. */
const GROUNDED_MAX_AGL_M = 2.6;
/** Maximum horizontal speed still treated as on-foot movement (craft/flight above this stays silent). */
const GROUNDED_MAX_SPEED_MPS = 22;

function clamp01(x: number): number {
  if (!(x > 0)) return 0;
  return Math.min(x, 1);
}

export interface SoundscapeAudioMath {
  readonly computeRimWallProximity: (u: number, widthM: number, zoneM?: number) => number;
  readonly computeRimWallPan: (u: number, yawRad: number) => number;
  readonly computeHighAltitudeFactor: (
    heightM: number,
    airThicknessM: number,
    airDensity: number,
  ) => number;
  readonly computeCraftAirspeedFactor?: (speedMps: number) => number;
}

export interface SoundscapePoseInput {
  readonly spec: RingSpec;
  readonly pos: RingPos;
  readonly yawRad: number;
  readonly speedMps: number;
  readonly airThicknessM: number;
  readonly light: Pick<LightSample, 'sunVisible' | 'skyLight'>;
  readonly groundH?: number;
  readonly probe?: WorldAcousticProbe;
  readonly craft?: CraftTelemetry;
  readonly hallResonance?: number;
}

/**
 * Computes sanitized `SoundscapeParams` from current pose, ring spec, local illumination, and
 * optional worldgen spatial probe without requiring live `AudioContext` state.
 */
export function computeSoundscapeSnapshotParams(
  input: SoundscapePoseInput,
  math: SoundscapeAudioMath,
): Partial<SoundscapeParams> {
  const { spec, pos, yawRad, speedMps, airThicknessM, light, groundH, probe, craft } = input;
  const density = Number.isFinite(spec.atmosphere.density)
    ? Math.max(0, spec.atmosphere.density)
    : 0;
  const h = Number.isFinite(pos.h) ? pos.h : 0;

  const hasOcean = (spec.oceanFraction ?? 0) > 0;
  const effectiveGroundH = probe ? probe.groundH : groundH;

  let submerged: number;
  let waterProximity: number;
  let waterFlow: number;
  let waterPan: number;
  let waterfallProximity = 0;
  let waterfallPan = 0;
  let shelter = 0;
  let cliffEcho = 0;
  let foliageRustle = 0;
  let biomeChorus = 0;

  if (probe) {
    submerged = probe.submerged;
    waterProximity = probe.waterProximity;
    waterFlow = probe.waterFlow;
    waterPan = probe.waterPan;
    waterfallProximity = probe.waterfallProximity;
    waterfallPan = probe.waterfallPan;
    shelter = probe.shelter;
    cliffEcho = probe.cliffEcho;
    foliageRustle = probe.foliageRustle;
    biomeChorus = probe.biomeChorus;
  } else {
    submerged = hasOcean && h < 0 ? clamp01(-h / SUBMERGE_DEPTH_M) : 0;
    const shore = hasOcean ? clamp01(1 - Math.abs(h) / SHORE_RANGE_M) : 0;
    waterProximity = Math.max(submerged, shore);
    waterFlow = 0.25;
    waterPan = 0;
  }

  const rimProximity = math.computeRimWallProximity(pos.u, spec.widthM);
  const rimPan = math.computeRimWallPan(pos.u, yawRad);
  const highAltitude = math.computeHighAltitudeFactor(h, airThicknessM, density);
  const craftResolved = resolveCraftSoundscape({
    craft,
    poseSpeedMps: speedMps,
    surfaceAirDensity: density,
    airThicknessM,
    heightM: h,
    computeCraftAirspeedFactor: math.computeCraftAirspeedFactor,
  });
  const craftAirspeed = craftResolved.craftAirspeed;
  if (craftResolved.waterSkimProximity > waterProximity) {
    waterProximity = craftResolved.waterSkimProximity;
  }
  if (craftResolved.waterSkimFlow > waterFlow) {
    waterFlow = craftResolved.waterSkimFlow;
  }

  const sunVis = Number.isFinite(light.sunVisible) ? clamp01(light.sunVisible) : 1;
  const skyLit = Number.isFinite(light.skyLight) ? clamp01(light.skyLight) : 1;
  const daylight = clamp01(0.75 * sunVis + 0.25 * skyLit);

  let enclosure = 0;
  let caveDepth = 0;
  let dripActivity = 0;
  if (effectiveGroundH !== undefined && Number.isFinite(effectiveGroundH)) {
    const depthBelowM = effectiveGroundH - h;
    if (depthBelowM > 1.2) {
      enclosure = clamp01((depthBelowM - 1.2) / 14);
      caveDepth = clamp01((depthBelowM - 2) / 45);
      const localWetness = probe ? probe.wetness : clamp01(spec.oceanFraction ?? 0);
      dripActivity =
        hasOcean || depthBelowM > 4 || localWetness > 0.2
          ? clamp01(0.2 + 0.55 * localWetness + 0.25 * caveDepth)
          : 0;
    }
  }

  const hallResonance =
    density <= 0.005 || highAltitude >= 0.995 || (airThicknessM > 0 && h >= airThicknessM)
      ? 0
      : clamp01(input.hallResonance ?? 0);

  return {
    airDensity: density,
    airThicknessM,
    shelter,
    submerged,
    waterProximity,
    waterFlow,
    waterPan,
    rimProximity,
    rimPan,
    highAltitude,
    enclosure,
    caveDepth,
    dripActivity,
    daylight,
    foliageRustle,
    biomeChorus,
    waterfallProximity,
    waterfallPan,
    cliffEcho,
    craftAirspeed,
    hallResonance,
  };
}

const flag: FeatureFlag = {
  name: 'audio-soundscape',
  task: 'audio-soundscape',
  turnsOn:
    'procedural AudioWorklet rim shear, upper-slab air, cave & canyon acoustics, spatial water/waterfalls, living canopy/chorus, craft slipstream, shadow-edge stillness, and directional captions',
  apply(app: App) {
    if (typeof window === 'undefined') return undefined;

    let disposed = false;
    let audioStarted = false;
    let ctx: AudioContext | null = null;
    let handle: SoundscapeAudioHandle | null = null;
    let footstepHandle: FootstepAudioHandle | null = null;
    let timer: ReturnType<typeof setInterval> | undefined;

    let lastTimeS = (() => {
      const cur = app.readCurrentView?.();
      return cur && Number.isFinite(cur.timeS) ? cur.timeS : 0;
    })();
    let hasSimTime = false;
    let repairedMask = 0;
    const prevPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
    let hasPrev = false;
    let prevTimeMs = 0;

    let audioMod: typeof import('@arcward/audio') | undefined;
    let lightMod: typeof import('@arcward/light') | undefined;
    let uiMod: typeof import('@arcward/ui') | undefined;
    let worldgenMod: (WorldgenAcousticModule & WorldgenBuildersHallModule) | undefined;
    let lightScratch: LightSample | undefined;
    let cueTracker: SoundscapeCueTracker | undefined;
    let cueScratch: SoundscapeParams | undefined;
    let footstepCadence: FootstepCadenceState | undefined;
    let cachedSpec: RingSpec | undefined;
    let cachedQueries: AcousticWorldQueries | null = null;
    let cachedHallQueries: BuildersHallQueries | null = null;
    const hallCache = createBuildersHallCache();

    const a11ySub = subscribeAudioA11yPreferences((prefs) => {
      if (disposed) return;
      handle?.setVolume(SOUNDSCAPE_BASE_VOLUME * prefs.ambienceGain);
      handle?.setParams({ mono: prefs.monoAudio });
      footstepHandle?.setVolume(FOOTSTEP_BASE_VOLUME * prefs.effectsGain);
      footstepHandle?.setParams({ mono: prefs.monoAudio });
    });

    const removeListeners = () => {
      window.removeEventListener('pointerdown', onGesture);
      window.removeEventListener('keydown', onGesture);
    };

    const releaseAudio = () => {
      const active = handle;
      handle = null;
      active?.stop();
      const activeSteps = footstepHandle;
      footstepHandle = null;
      activeSteps?.stop();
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

    const offRing = app.onRingChange?.((next) => {
      if (disposed) return;
      hasPrev = false;
      lastTimeS = Number.isFinite(next.timeS) ? next.timeS : 0;
      hasSimTime = true;
      repairedMask = 0;
      cachedSpec = undefined;
      cachedQueries = null;
      cachedHallQueries = null;
      if (audioMod) {
        cueTracker = audioMod.createSoundscapeCueTracker();
        footstepCadence = audioMod.createFootstepCadence();
      }
    });

    const syncFromPose = () => {
      if (disposed || !audioMod || !lightMod || !lightScratch || !cueTracker || !cueScratch) {
        return;
      }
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

      const now = performance.now();
      let speedMps = 0;
      let horizontalSpeedMps = 0;
      let dtS = 0;
      let teleported = false;
      if (hasPrev && now > prevTimeMs) {
        dtS = (now - prevTimeMs) / 1000;
        const dS =
          Number.isFinite(spec.circumferenceM) && spec.circumferenceM > 0
            ? deltaPosS(prevPos, live.pos, spec.circumferenceM)
            : (live.pos.ts0 - prevPos.ts0) * TILE_BASE_M + (live.pos.s - prevPos.s);
        const dU = live.pos.u - prevPos.u;
        const dH = live.pos.h - prevPos.h;
        const dist = Math.hypot(dS, dU, dH);
        if (!Number.isFinite(dist) || dist >= TELEPORT_POLL_M) {
          teleported = true;
        } else if (dtS > 0.005) {
          speedMps = dist / dtS;
          horizontalSpeedMps = Math.hypot(dS, dU) / dtS;
        }
      }
      prevPos.ts0 = live.pos.ts0;
      prevPos.s = live.pos.s;
      prevPos.u = live.pos.u;
      prevPos.h = live.pos.h;
      hasPrev = true;
      prevTimeMs = now;

      const airThicknessM = computeSlabThicknessM(spec, audioMod.DEFAULT_AIR_THICKNESS_M);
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

      const yawRad = Number.isFinite(live.look[0]) ? live.look[0] : 0;
      let probe: WorldAcousticProbe | undefined;
      if (worldgenMod) {
        if (cachedSpec !== spec) {
          cachedSpec = spec;
          try {
            cachedQueries = createWorldgenAcousticQueries(worldgenMod, spec);
          } catch {
            cachedQueries = null;
          }
          try {
            cachedHallQueries = createWorldgenBuildersHallQueries(worldgenMod, spec);
          } catch {
            cachedHallQueries = null;
          }
        }
        if (cachedQueries) {
          try {
            probe = probeWorldAcoustics(spec, live.pos, yawRad, cachedQueries);
          } catch {
            probe = undefined;
          }
        }
      }

      const density = Number.isFinite(spec.atmosphere.density)
        ? Math.max(0, spec.atmosphere.density)
        : 0;
      let hallResonance = 0;
      if (cachedHallQueries) {
        try {
          hallResonance = computeBuildersHallResonance({
            spec,
            pos: live.pos,
            airDensity: density,
            airThicknessM,
            groundH: probe?.groundH,
            queries: cachedHallQueries,
            cache: hallCache,
          });
        } catch {
          hallResonance = 0;
        }
      }
      const craft = readLatestCraftTelemetry(app);
      const craftResolved = resolveCraftSoundscape({
        craft,
        poseSpeedMps: speedMps,
        poseHorizontalSpeedMps: horizontalSpeedMps,
        surfaceAirDensity: density,
        airThicknessM,
        heightM: live.pos.h,
        computeCraftAirspeedFactor: audioMod.computeCraftAirspeedFactor,
      });

      const patch = computeSoundscapeSnapshotParams(
        {
          spec,
          pos: live.pos,
          yawRad,
          speedMps: craftResolved.speedMps,
          airThicknessM,
          light: lightScratch,
          probe,
          craft,
          hallResonance,
        },
        audioMod,
      );

      // Keep directional captions updating at 10 Hz even before audio starts or when muted.
      audioMod.mergeSoundscapeParams(cueScratch, patch);
      const events = audioMod.evaluateSoundscapeCues(cueTracker, cueScratch, now);
      if (uiMod && typeof document !== 'undefined' && events.length > 0) {
        for (const ev of events) {
          document.dispatchEvent(new CustomEvent(uiMod.AUDIO_SOUNDSCAPE_CUE_EVENT, { detail: ev }));
        }
      }

      if (handle) {
        // Stream true altitude & authoritative speed directly into SoundscapeProcessor so
        // upper-slab high-altitude hiss, rim-wall shear, and craft slipstream stay exact (#1131, #331).
        handle.setMotion(live.pos.h, craftResolved.speedMps);
        handle.setParams(patch);
      }

      if (footstepHandle && footstepCadence) {
        if (teleported || craftResolved.resetFootstepCadence) {
          footstepCadence = audioMod.createFootstepCadence();
        }
        if (!craftResolved.resetFootstepCadence) {
          footstepHandle.setParams({
            airDensity: density,
            airThicknessM,
            heightM: live.pos.h,
          });
          const aglM = probe ? live.pos.h - probe.groundH : Number.POSITIVE_INFINITY;
          const probeGrounded =
            probe !== undefined &&
            aglM <= GROUNDED_MAX_AGL_M &&
            aglM >= -1.0 &&
            probe.submerged < 0.7 &&
            craftResolved.horizontalSpeedMps < GROUNDED_MAX_SPEED_MPS;
          const grounded =
            craftResolved.groundedOverride !== undefined
              ? craftResolved.groundedOverride && (probe ? probe.submerged < 0.7 : true)
              : probeGrounded;
          const step = audioMod.advanceFootstepCadence(footstepCadence, {
            dtS,
            horizontalSpeedMps: craftResolved.horizontalSpeedMps,
            heightM: live.pos.h,
            grounded,
            material: probe?.surfaceMaterial ?? 'grass',
          });
          if (step) {
            footstepHandle.trigger(step.material, step.kind, step.intensity, step.pan);
          }
        }
      }
    };

    const lazyModules = Promise.all([
      import('@arcward/audio'),
      import('@arcward/light'),
      import('@arcward/ui'),
    ]).then(([a, l, u]) => {
      if (disposed) return;
      audioMod = a;
      lightMod = l;
      uiMod = u;
      lightScratch = l.createLightSample();
      cueTracker = a.createSoundscapeCueTracker();
      cueScratch = a.emptySoundscapeParams();
      footstepCadence = a.createFootstepCadence();
      syncFromPose();
      if (timer === undefined) {
        timer = setInterval(syncFromPose, POLL_MS);
      }
    });
    lazyModules.catch((err: unknown) => {
      if (!disposed) obs.error(err, { where: 'flag.audio-soundscape.init' });
    });

    void import('@arcward/worldgen')
      .then((w) => {
        if (!disposed) worldgenMod = w;
      })
      .catch(() => {});

    const onGesture = () => {
      if (disposed || audioStarted || typeof AudioContext === 'undefined') return;
      audioStarted = true;
      removeListeners();
      let audioCtx: AudioContext;
      try {
        audioCtx = new AudioContext();
      } catch (err: unknown) {
        obs.error(err, { where: 'flag.audio-soundscape' });
        return;
      }
      ctx = audioCtx;
      const resumePromise = audioCtx.resume().catch(() => {});

      void Promise.all([lazyModules, resumePromise])
        .then(async () => {
          if (disposed || !audioMod || !app.spec) {
            releaseAudio();
            return;
          }
          const spec = app.spec;
          const density = Number.isFinite(spec.atmosphere.density)
            ? Math.max(0, spec.atmosphere.density)
            : 0;
          const airThicknessM = computeSlabThicknessM(spec, audioMod.DEFAULT_AIR_THICKNESS_M);
          const live = app.readLiveView();
          const initialH = live && Number.isFinite(live.pos.h) ? live.pos.h : 0;

          const a11y = a11ySub.get();
          const active = audioMod.startSoundscapeAudio(audioCtx, null, {
            volume: SOUNDSCAPE_BASE_VOLUME * a11y.ambienceGain,
            seed: spec.seed ?? 0x9e37_79b9,
            initialHeightM: initialH,
            initialSpeedMps: 0,
            initialParams: {
              airDensity: density,
              airThicknessM,
              mono: a11y.monoAudio,
            },
          });
          handle = active;
          const activeSteps = audioMod.startFootstepAudio(audioCtx, {
            volume: FOOTSTEP_BASE_VOLUME * a11y.effectsGain,
            seed: spec.seed ?? 0x9e37_79b9,
            initialParams: {
              airDensity: density,
              airThicknessM,
              heightM: initialH,
              mono: a11y.monoAudio,
            },
          });
          footstepHandle = activeSteps;
          // Footsteps are additive: if their worklet fails to load, stop footsteps cleanly while
          // keeping the main soundscape running.
          void activeSteps.ready.catch(() => {
            if (footstepHandle === activeSteps) {
              footstepHandle = null;
              activeSteps.stop();
            }
          });
          try {
            await active.ready;
          } catch {
            releaseAudio();
            return;
          }
          if (disposed) {
            releaseAudio();
            return;
          }
          syncFromPose();
        })
        .catch((err: unknown) => {
          obs.error(err, { where: 'flag.audio-soundscape' });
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
      offView?.();
      offRepairs?.();
      cachedSpec = undefined;
      cachedQueries = null;
      cachedHallQueries = null;
      a11ySub.stop();
      removeListeners();
      releaseAudio();
    };
  },
};

export default flag;

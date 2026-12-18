// Lazy runtime for `?flags=audio-soundscape` (docs/tasks/audio-soundscape.md, #1131, #1132).
// Split out of `apps/web/src/flags/audio-soundscape.ts` so world-probe, builders-hall, craft
// bridge, and soundscape polling stay off the cold-boot `wire` chunk.
import type {
  FootstepAudioHandle,
  FootstepCadenceState,
  SoundscapeAudioHandle,
  SoundscapeCueTracker,
  SoundscapeParams,
} from '@arcward/audio';
import {
  deltaPosS,
  type LightSample,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import type { App, AppRingUpdate } from '../app.ts';
import { readLatestCraftTelemetry } from '../craft/bridge.ts';
import { resolveCraftSoundscape } from '../craft/soundscape-bridge.ts';
import { reportLazyImportError } from '../skeleton/stale-chunk.ts';
import { subscribeAudioA11yPreferences, subscribeAudioMutePreference } from './a11y-bridge.ts';
import {
  type AudioGestureUnlock,
  enqueueAudioPostUnlock,
  releaseUnlockedAudioContext,
} from './gesture-unlock.ts';
import { computeSlabThicknessM, wrapAudioAbsS } from './slab.ts';
import { computeSoundscapeSnapshotParams } from './soundscape-params.ts';
import { createAudioWorldProbeClient } from './world-probe-client.ts';

const POLL_MS = 100;
/** Subtle macro-space ambient soundscape bed (`#5231`). */
export const SOUNDSCAPE_BASE_VOLUME = 0.18;
/** Coordinated `-40%` cross-duck factor applied to the ambient soundscape bed when `audio-director` is active (#6305). */
export const SOUNDSCAPE_WITH_DIRECTOR_DUCK = 0.6;
/** Footstep transient bed kept clear above the subtle ambient floor (`#5231`). */
export const FOOTSTEP_BASE_VOLUME = 0.3;
const AUDIO_DIRECTOR_ACTIVE_ATTR = 'data-arcward-audio-director';
const AUDIO_DIRECTOR_STATUS_EVENT = 'arcward:audio-director-status';
const AUDIO_DIRECTOR_GLOBAL_KEY = '__arcwardAudioDirector';
/** Distances larger than this in one 100 ms poll are treated as teleports/ring jumps, not speed. */
const TELEPORT_POLL_M = 50_000;
/** Maximum height above terrain (eye height + step clearance) still considered grounded. */
const GROUNDED_MAX_AGL_M = 2.6;
/** Maximum horizontal speed still treated as on-foot movement (craft/flight above this stays silent). */
const GROUNDED_MAX_SPEED_MPS = 22;
/** Inlined from `@arcward/ui` (pinned strictly equal in `skeleton/bundle-diet.test.ts`, #4765). */
export const SOUNDSCAPE_BOOT_CUE_EVENT = 'arcward:audio-soundscape-cue';

function safeObsError(err: unknown, where: string): void {
  reportLazyImportError(err, where, { where });
}

function readAtmosphereDensity(spec: RingSpec): number {
  const raw = spec.atmosphere?.density;
  return typeof raw === 'number' && Number.isFinite(raw) ? Math.max(0, raw) : 0;
}

export interface SoundscapeBootHandle {
  onViewTime(timeS: number): void;
  onRepairs(repairedMask: number): void;
  onRingChange(next: AppRingUpdate): void;
  dispose(): void;
}

export interface SoundscapeBootInitialState {
  readonly initialTimeS?: number;
  readonly initialRepairedMask?: number;
}

export function attachAudioSoundscape(
  app: App,
  gesture: AudioGestureUnlock,
  initial: SoundscapeBootInitialState | null = {},
): SoundscapeBootHandle {
  const safeInitial: SoundscapeBootInitialState =
    initial && typeof initial === 'object' && !Array.isArray(initial) ? initial : {};
  const initTimeVal = Object.hasOwn(safeInitial, 'initialTimeS')
    ? safeInitial.initialTimeS
    : undefined;
  const initMaskVal = Object.hasOwn(safeInitial, 'initialRepairedMask')
    ? safeInitial.initialRepairedMask
    : undefined;

  let disposed = false;
  let ctx: AudioContext | null = null;
  let handle: SoundscapeAudioHandle | null = null;
  let footstepHandle: FootstepAudioHandle | null = null;
  let timer: ReturnType<typeof setInterval> | undefined;

  let lastTimeS =
    typeof initTimeVal === 'number' && Number.isFinite(initTimeVal)
      ? initTimeVal
      : (() => {
          try {
            const cur = app.readCurrentView?.();
            return cur && Number.isFinite(cur.timeS) ? cur.timeS : 0;
          } catch {
            return 0;
          }
        })();
  let hasSimTime = typeof initTimeVal === 'number' && Number.isFinite(initTimeVal);
  let repairedMask = (typeof initMaskVal === 'number' ? initMaskVal : 0) >>> 0;
  const prevPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  let hasPrev = false;
  let prevTimeMs = 0;

  let audioMod: typeof import('./soundscape-audio-shim.ts') | undefined;
  let lightMod: typeof import('../shared/light-sample-shim.ts') | undefined;
  let lightScratch: LightSample | undefined;
  let cueTracker: SoundscapeCueTracker | undefined;
  let cueScratch: SoundscapeParams | undefined;
  let footstepCadence: FootstepCadenceState | undefined;
  const probeClient = createAudioWorldProbeClient();

  type DirectorStatus = { active?: boolean; traversal?: { active?: boolean } };
  const readDirector = (): DirectorStatus | undefined => {
    try {
      return (
        globalThis as typeof globalThis & {
          __arcwardAudioDirector?: { getStatus?: () => DirectorStatus };
        }
      )[AUDIO_DIRECTOR_GLOBAL_KEY]?.getStatus?.();
    } catch {
      return undefined;
    }
  };
  const readDirectorActive = (status: DirectorStatus | undefined): boolean => {
    if (
      status?.active === true ||
      (Array.isArray(app?.flags) && app.flags.includes('audio-director'))
    )
      return true;
    try {
      return (
        typeof document !== 'undefined' &&
        document.documentElement?.getAttribute?.(AUDIO_DIRECTOR_ACTIVE_ATTR) === 'on'
      );
    } catch {
      return false;
    }
  };
  const initialDirector = readDirector();
  let directorActive = readDirectorActive(initialDirector);
  // The flag alone does not mean the traversal worklet loaded. Keep material
  // footsteps available on startup and if the director falls back or stops.
  let traversalActive = directorActive && initialDirector?.traversal?.active === true;
  const stepVolume = () => (traversalActive ? 0 : FOOTSTEP_BASE_VOLUME);
  const effectiveSoundscapeVolume = () =>
    SOUNDSCAPE_BASE_VOLUME * (directorActive ? SOUNDSCAPE_WITH_DIRECTOR_DUCK : 1);

  const applyOutputGains = () => {
    const prefs = a11ySub.get();
    const muteFactor = muteSub.get() ? 0 : 1;
    try {
      handle?.setVolume(effectiveSoundscapeVolume() * prefs.ambienceGain * muteFactor);
    } catch {
      // Ignore handle volume update errors.
    }
    try {
      footstepHandle?.setVolume(stepVolume() * prefs.effectsGain * muteFactor);
    } catch {
      // Ignore footstep volume update errors.
    }
  };

  const onDirectorStatus = (ev: Event) => {
    if (disposed) return;
    const status = (ev as CustomEvent<DirectorStatus>).detail ?? readDirector();
    const next = status?.active ?? readDirectorActive(status);
    const traversal = next && status?.traversal?.active === true;
    if (next === directorActive && traversal === traversalActive) return;
    if (traversal !== traversalActive && audioMod)
      footstepCadence = audioMod.createFootstepCadence();
    directorActive = next;
    traversalActive = traversal;
    applyOutputGains();
  };
  try {
    if (typeof document !== 'undefined') {
      document.addEventListener?.(AUDIO_DIRECTOR_STATUS_EVENT, onDirectorStatus);
    }
  } catch {
    // Ignore restricted document listener environments cleanly.
  }

  const a11ySub = subscribeAudioA11yPreferences((prefs) => {
    if (disposed) return;
    applyOutputGains();
    try {
      handle?.setParams({ mono: prefs.monoAudio });
    } catch {
      // Ignore handle errors.
    }
    try {
      footstepHandle?.setParams({ mono: prefs.monoAudio });
    } catch {
      // Ignore footstep handle errors.
    }
  });

  const muteSub = subscribeAudioMutePreference(() => {
    if (disposed) return;
    applyOutputGains();
  });

  const releaseAudio = () => {
    const active = handle;
    handle = null;
    try {
      active?.stop();
    } catch {
      // Ignore soundscape teardown errors.
    }
    const activeSteps = footstepHandle;
    footstepHandle = null;
    try {
      activeSteps?.stop();
    } catch {
      // Ignore footstep teardown errors.
    }
    const closing = ctx;
    ctx = null;
    releaseUnlockedAudioContext(closing, gesture);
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

  const onRingChange = (next: AppRingUpdate) => {
    if (disposed || !next || typeof next !== 'object') return;
    hasPrev = false;
    lastTimeS = Number.isFinite(next.timeS) ? next.timeS : 0;
    hasSimTime = true;
    repairedMask = 0;
    probeClient.setRing(next.spec);
    if (audioMod) {
      cueTracker = audioMod.createSoundscapeCueTracker();
      footstepCadence = audioMod.createFootstepCadence();
    }
  };

  const syncFromPose = () => {
    if (disposed || !audioMod || !lightMod || !lightScratch || !cueTracker || !cueScratch) {
      return;
    }
    if (typeof document !== 'undefined' && document.hidden) return;
    const spec = app.spec;
    if (!spec) return;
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
      const dist = Number.isFinite(dS) ? Math.hypot(dS, dU, dH) : Number.POSITIVE_INFINITY;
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
    let curView: ReturnType<NonNullable<App['readCurrentView']>> | null = null;
    if (!hasSimTime) {
      try {
        curView = app.readCurrentView?.() ?? null;
      } catch {
        curView = null;
      }
    }
    const lightTimeS = curView && Number.isFinite(curView.timeS) ? curView.timeS : lastTimeS;
    const safeAbsS = wrapAudioAbsS(live.pos, spec.circumferenceM);
    lightMod.lightAtInto(spec, safeAbsS, live.pos.u, lightTimeS, lightScratch, repairedMask);

    const rawYaw = live.look?.[0];
    const yawRad = typeof rawYaw === 'number' && Number.isFinite(rawYaw) ? rawYaw : 0;
    const density = readAtmosphereDensity(spec);
    probeClient.requestProbe(spec, live.pos, yawRad, density, airThicknessM);
    const { probe, hallResonance } = probeClient.getLatest();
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
    if (typeof document !== 'undefined' && events.length > 0) {
      for (const ev of events) {
        try {
          document.dispatchEvent(new CustomEvent(SOUNDSCAPE_BOOT_CUE_EVENT, { detail: ev }));
        } catch {
          // Ignore DOM dispatch errors so audio parameters still stream.
        }
      }
    }

    if (handle) {
      // Stream true altitude & authoritative speed directly into SoundscapeProcessor so
      // upper-slab high-altitude hiss, rim-wall shear, and craft slipstream stay exact (#1131, #331).
      try {
        handle.setMotion(live.pos.h, craftResolved.speedMps);
        handle.setParams(patch);
      } catch {
        // Ignore post-teardown handle errors.
      }
    }

    if (!traversalActive && footstepHandle && footstepCadence) {
      if (teleported || craftResolved.resetFootstepCadence) {
        footstepCadence = audioMod.createFootstepCadence();
      }
      if (!craftResolved.resetFootstepCadence) {
        try {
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
        } catch {
          // Ignore post-teardown footstep handle errors.
        }
      }
    }
  };

  const lazyModules = Promise.all([
    import('./soundscape-audio-shim.ts'),
    import('../shared/light-sample-shim.ts'),
  ]).then(([a, l]) => {
    if (disposed) return;
    audioMod = a;
    lightMod = l;
    lightScratch = l.createLightSample();
    cueTracker = a.createSoundscapeCueTracker();
    cueScratch = a.emptySoundscapeParams();
    footstepCadence = a.createFootstepCadence();
    syncFromPose();
    if (timer === undefined) {
      timer = setInterval(syncFromPose, POLL_MS);
      (timer as unknown as { unref?: () => void }).unref?.();
    }
  });
  lazyModules.catch((err: unknown) => {
    if (!disposed) safeObsError(err, 'flag.audio-soundscape.init');
  });

  gesture.onUnlock(({ resumePromise }) => {
    if (disposed) return;
    const audioCtx = gesture.takeContext();
    if (!audioCtx) return;
    ctx = audioCtx;

    void Promise.all([lazyModules, resumePromise])
      .then(async () => {
        if (disposed || !audioMod || !app.spec) {
          releaseAudio();
          return;
        }
        const spec = app.spec;
        const density = readAtmosphereDensity(spec);
        const airThicknessM = computeSlabThicknessM(spec, audioMod.DEFAULT_AIR_THICKNESS_M);
        let live: ReturnType<App['readLiveView']> = null;
        try {
          live = app.readLiveView();
        } catch {
          live = null;
        }
        const initialH = live?.pos && Number.isFinite(live.pos.h) ? live.pos.h : 0;

        const a11y = a11ySub.get();
        const muteFactor = muteSub.get() ? 0 : 1;
        const startWorklets = async () => {
          if (disposed || !audioMod) {
            releaseAudio();
            return;
          }
          const active = audioMod.startSoundscapeAudio(audioCtx, null, {
            volume: effectiveSoundscapeVolume() * a11y.ambienceGain * muteFactor,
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
            volume: stepVolume() * a11y.effectsGain * muteFactor,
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
              try {
                activeSteps.stop();
              } catch {
                // Ignore teardown errors.
              }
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
        };
        if (typeof AudioWorkletNode === 'function') {
          enqueueAudioPostUnlock(
            () => {
              void startWorklets();
            },
            { isDisposed: () => disposed },
          );
        } else {
          await startWorklets();
        }
      })
      .catch((err: unknown) => {
        safeObsError(err, 'flag.audio-soundscape');
        releaseAudio();
      });
  });

  return {
    onViewTime,
    onRepairs,
    onRingChange,
    dispose() {
      disposed = true;
      if (timer !== undefined) {
        clearInterval(timer);
        timer = undefined;
      }
      try {
        if (typeof document !== 'undefined') {
          document.removeEventListener?.(AUDIO_DIRECTOR_STATUS_EVENT, onDirectorStatus);
        }
      } catch {
        // Ignore director listener cleanup errors.
      }
      probeClient.dispose();
      a11ySub.stop();
      muteSub.stop();
      releaseAudio();
    },
  };
}

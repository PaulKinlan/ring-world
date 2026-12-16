// Runtime integration for `?flags=audio-director` (Concept Sweep Lens 3 #1c):
// Wires `getSharedAudioDirector()` + `createAmbientMusicController()` + `AcousticCueBus` into
// `apps/web`, synchronizing RingSpec DNA, earned-moment blooms, live wind/enclosure/daylight/
// eclipse modulation, `a11y-settings` mono/gain mix, WCAG 2.2 AA directional captions, and
// a lightweight status/mute hook (`window.__arcwardAudioDirector` + `Alt+Shift+D`).
import {
  type AmbientMusicController,
  type AudioDirector,
  acquireSharedAudioContext,
  createAmbientMusicController,
  getSharedAudioDirector,
  type MusicCaptionEvent,
} from '@arcward/audio';
import { obs } from '@arcward/obs';
import type { App } from '../app.ts';
import {
  AUDIO_CAPTIONS_CUE_EVENT,
  AUDIO_SOUNDSCAPE_ACTIVE_ATTR,
  AUDIO_SOUNDSCAPE_STATE_EVENT,
  type AudioA11yPreferences,
  publishAudioMutePreference,
  subscribeAudioA11yPreferences,
  subscribeAudioMutePreference,
} from '../audio/a11y-bridge.ts';
import {
  adoptSharedAudioGestureContext,
  borrowSharedAudioGestureContext,
  enqueueAudioPostUnlock,
  isAudioContextSettled,
  peekSharedAudioGestureContext,
  runAudioPostUnlock,
  unlockAudioContextOnGesture,
} from '../audio/gesture-unlock.ts';
import {
  type AttachAudioDirectorOptions,
  AUDIO_DIRECTOR_WITH_SOUNDSCAPE_DUCK,
  type LightModuleLike,
  type WorldgenHeightLike,
} from './options.ts';
import { createBloomTrigger } from './runtime/bloom-dispatch.ts';
import { createEngineLauncher, type EngineContext, safeCall } from './runtime/context.ts';
import {
  buildDirectorStatus,
  createDirectorController,
  createDirectorEngines,
} from './runtime/engine-registry.ts';
import { attachRingReset } from './runtime/ring-reset.ts';
import {
  createDirectorSessionState,
  createInitialEngineInputs,
  dispatchDocEvent,
  syncA11yToDirector,
} from './runtime/session-state.ts';
import { attachWeatherCaveEvents } from './runtime/weather-cave-events.ts';
import { attachWorldActivityEvents } from './runtime/world-activity-events.ts';
import { attachWorldPoll } from './runtime/world-poll.ts';
import {
  AUDIO_DIRECTOR_GLOBAL_KEY,
  AUDIO_DIRECTOR_MUSIC_BASE_GAIN,
  AUDIO_DIRECTOR_POLL_MS,
  AUDIO_DIRECTOR_STATUS_EVENT,
  type AudioDirectorController,
  type AudioDirectorStatus,
  acousticCueToCaptionDetail,
  ringSpecToMusicSeed,
  shouldToggleAudioDirectorMute,
} from './types.ts';

export {
  type AttachAudioDirectorOptions,
  AUDIO_DIRECTOR_WITH_SOUNDSCAPE_DUCK,
  type LightModuleLike,
  type WorldgenHeightLike,
};

/**
 * Wires the unified `AudioDirector`, ring-seeded generative ambient music (`createAmbientMusicController`),
 * and `AcousticCueBus` into `apps/web` for `?flags=audio-director`.
 */
export function attachAudioDirector(
  app: App,
  opts: AttachAudioDirectorOptions = {},
): AudioDirectorController {
  const win =
    opts.win !== undefined
      ? opts.win
      : typeof window !== 'undefined'
        ? (window as unknown as Window & Record<string, unknown>)
        : null;
  const doc = opts.doc !== undefined ? opts.doc : typeof document !== 'undefined' ? document : null;
  const nowMs =
    typeof opts.nowMs === 'function'
      ? opts.nowMs
      : () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
  const pollMs =
    opts.pollMs !== undefined && Number.isFinite(opts.pollMs) && opts.pollMs >= 0
      ? Math.floor(opts.pollMs)
      : AUDIO_DIRECTOR_POLL_MS;

  let director: AudioDirector;
  let releaseSharedContextBorrow: (() => void) | null = null;
  if (opts.director) {
    director = opts.director;
  } else {
    const existingGestureCtx = peekSharedAudioGestureContext();
    if (existingGestureCtx && existingGestureCtx.state !== 'closed') {
      acquireSharedAudioContext(() => existingGestureCtx);
    }
    director = getSharedAudioDirector({ nowMs });
    const dirCtx = director.context as AudioContext | null;
    if (dirCtx && dirCtx.state !== 'closed') {
      releaseSharedContextBorrow =
        existingGestureCtx && dirCtx === existingGestureCtx
          ? borrowSharedAudioGestureContext()
          : adoptSharedAudioGestureContext(dirCtx, Boolean(opts.initialGestureUnlocked));
    }
  }

  const inputs = createInitialEngineInputs(app, opts, win);
  const session = createDirectorSessionState(app, opts);
  let pollTimer: ReturnType<typeof setInterval> | undefined;

  const { launchEngine, loadingEngines, failedEngines } = createEngineLauncher(
    opts,
    director,
    inputs,
  );
  const handleMusicCaption = (ev: MusicCaptionEvent): void => {
    if (inputs.disposed) return;
    director.emitCue({
      id: `music-${ev.kind}`,
      kind: 'chime',
      caption: ev.label,
      intensity: 0.72,
      ttlMs: 3_500,
    });
  };

  const hasSoundscapeFlag = Array.isArray(app?.flags) && app.flags.includes('audio-soundscape');
  const readSoundscapeActive = (): boolean => {
    if (hasSoundscapeFlag) return true;
    try {
      return doc?.documentElement?.getAttribute?.(AUDIO_SOUNDSCAPE_ACTIVE_ATTR) === 'on';
    } catch {
      return false;
    }
  };
  let soundscapeActive = readSoundscapeActive();
  const effectiveA11y = (prefs: AudioA11yPreferences = a11ySub.get()): AudioA11yPreferences =>
    soundscapeActive
      ? { ...prefs, ambienceGain: prefs.ambienceGain * AUDIO_DIRECTOR_WITH_SOUNDSCAPE_DUCK }
      : prefs;

  const a11ySub = subscribeAudioA11yPreferences(
    (prefs) => {
      if (inputs.disposed) return;
      syncA11yToDirector(director, prefs);
      syncMusicMix(prefs);
      emitStatus();
    },
    { doc, storage: opts.storage },
  );

  const initialA11y = a11ySub.get();
  syncA11yToDirector(director, initialA11y);

  let broadcastingMute = false;
  const muteSub = subscribeAudioMutePreference(
    (muted) => {
      if (inputs.disposed || broadcastingMute) return;
      applyMutedState(muted, false);
    },
    { doc, storage: opts.storage },
  );
  if (muteSub.get() && !director.getMixState().muted) {
    director.setMuted(true);
  }

  const music: AmbientMusicController = opts.createMusic
    ? opts.createMusic(director.context, handleMusicCaption, app.spec)
    : createAmbientMusicController(director.context, {
        ring: ringSpecToMusicSeed(app.spec),
        params: {
          gain: director.getMixState().muted
            ? 0
            : AUDIO_DIRECTOR_MUSIC_BASE_GAIN * effectiveA11y(initialA11y).ambienceGain,
          daylight: inputs.daylight,
          eclipse: inputs.eclipse,
          windIntensity: inputs.windIntensity,
          enclosure: inputs.enclosure,
          duck: session.stormDuck,
          mono: initialA11y.monoAudio,
        },
        onCaption: handleMusicCaption,
        nowMs,
      });

  const engineContext: EngineContext = {
    app,
    opts,
    inputs,
    director,
    nowMs,
    a11ySub: { get: () => effectiveA11y() },
    music,
    failedEngines,
    launchEngine,
    emitStatus: () => emitStatus(),
  };
  // Construct only per-attachment controllers here; worklet imports wait for launchEngine.
  const engines = createDirectorEngines(engineContext);
  const allEngines = Object.values(engines);

  const syncMusicMix = (prefs: AudioA11yPreferences = a11ySub.get()): void => {
    if (inputs.disposed) return;
    const coordinated = effectiveA11y(prefs);
    const mix = director.getMixState();
    const effectiveGain = mix.muted
      ? 0
      : AUDIO_DIRECTOR_MUSIC_BASE_GAIN * coordinated.ambienceGain * mix.duckFactors.ambience;
    music.setParams({
      gain: effectiveGain,
      mono: mix.mono,
      windIntensity: inputs.windIntensity,
      enclosure: inputs.enclosure,
      daylight: inputs.daylight,
      eclipse: inputs.eclipse,
      duck: session.stormDuck,
    });
    for (const engine of allEngines) engine.sync(coordinated);
  };
  const onSoundscapeState = (ev: Event): void => {
    if (inputs.disposed) return;
    const detail = (ev as CustomEvent<{ active?: unknown }> | undefined)?.detail;
    const next =
      hasSoundscapeFlag ||
      (detail && typeof detail === 'object' && Object.hasOwn(detail, 'active')
        ? detail.active === true
        : readSoundscapeActive());
    if (next === soundscapeActive) return;
    soundscapeActive = next;
    syncMusicMix();
    emitStatus();
  };
  doc?.addEventListener?.(AUDIO_SOUNDSCAPE_STATE_EVENT, onSoundscapeState);

  const getStatus = (): AudioDirectorStatus =>
    buildDirectorStatus(director, inputs, session, music.profile, engines);

  const emitStatus = (): void => {
    if (inputs.disposed) return;
    dispatchDocEvent(doc, AUDIO_DIRECTOR_STATUS_EVENT, getStatus());
  };

  // Forward every AcousticCue emitted on the shared bus straight to WCAG 2.2 AA directional captions.
  const offCues = director.cues.subscribe((cue) => {
    if (inputs.disposed) return;
    const live = app.readLiveView?.();
    if (live && Number.isFinite(live.look[0])) {
      inputs.listenerYawRad = live.look[0];
    }
    const detail = acousticCueToCaptionDetail(cue, inputs.listenerYawRad);
    dispatchDocEvent(doc, AUDIO_CAPTIONS_CUE_EVENT, detail);
  });

  const triggerBloom = createBloomTrigger({
    inputs,
    session,
    director,
    music,
    engines,
    emitStatus,
  });

  const runUnlockAttempt = (ev?: Event): Promise<boolean> | boolean => {
    if (inputs.disposed) return true;
    const firstUnlock = !inputs.unlocked;
    inputs.unlocked = true;
    const resumePromise = director.resume();
    const syncImmediately =
      !ev || Boolean(opts.createMusic) || typeof AudioWorkletNode !== 'function';
    const startSubsystems = () => {
      if (inputs.disposed) return;
      music.unlock();
      if (!firstUnlock) return;
      if (syncImmediately) {
        for (const engine of allEngines) engine.ensureStarted();
        syncMusicMix();
        emitStatus();
        return;
      }
      const waves: ReadonlyArray<() => void> = [
        () => {
          engines.habitat.ensureStarted();
          engines.traversal.ensureStarted();
        },
        () => {
          engines.biome.ensureStarted();
          engines.beacons.ensureStarted();
        },
        () => {
          engines.water.ensureStarted();
          engines.storm.ensureStarted();
        },
        () => {
          engines.shelter.ensureStarted();
          engines.soaringWind.ensureStarted();
        },
        () => {
          engines.cylinder.ensureStarted();
          engines.volcanic.ensureStarted();
        },
        () => {
          engines.glacier.ensureStarted();
          engines.desert.ensureStarted();
        },
        () => {
          engines.buildersGate.ensureStarted();
          engines.maglev.ensureStarted();
        },
        () => {
          engines.excavation.ensureStarted();
          engines.caveDrip.ensureStarted();
        },
        () => {
          engines.auroraChoir.ensureStarted();
          engines.tidalEstuary.ensureStarted();
        },
        () => {
          engines.redwoodCanopy.ensureStarted();
          engines.obsidianSteppe.ensureStarted();
        },
        () => {
          engines.coralLagoon.ensureStarted();
          engines.salarSaltflats.ensureStarted();
          syncMusicMix();
          emitStatus();
        },
      ];
      for (const runWave of waves) {
        enqueueAudioPostUnlock(runWave, { isDisposed: () => inputs.disposed });
      }
    };
    runAudioPostUnlock(ev, startSubsystems, {
      forceSync: Boolean(opts.createMusic),
      isDisposed: () => inputs.disposed,
    });
    if (director.context === null) return true;
    return resumePromise;
  };

  const syncAllEngineGains = (): void => {
    syncMusicMix();
    engines.habitat.sync();
    engines.biome.sync();
    engines.beacons.sync();
    engines.water.sync();
    engines.cylinder.sync();
    engines.volcanic.sync();
    engines.glacier.sync();
    engines.desert.sync();
    engines.shelter.sync();
    engines.buildersGate.sync();
    engines.maglev.sync();
    engines.soaringWind.sync();
    engines.excavation.sync();
    engines.caveDrip.sync();
    engines.auroraChoir.sync();
    engines.tidalEstuary.sync();
    engines.redwoodCanopy.sync();
    engines.obsidianSteppe.sync();
    engines.coralLagoon.sync();
    engines.salarSaltflats.sync();
  };

  function applyMutedState(muted: boolean, broadcast: boolean): void {
    if (inputs.disposed) return;
    const next = Boolean(muted);
    director.setMuted(next);
    syncAllEngineGains();
    director.emitCue({
      id: 'audio-director-mute',
      kind: 'ambient',
      caption: next ? 'Audio muted' : 'Audio unmuted',
      intensity: 0.5,
      ttlMs: 2_200,
    });
    if (broadcast) {
      broadcastingMute = true;
      try {
        publishAudioMutePreference(next, {
          doc,
          storage:
            opts.storage === undefined
              ? undefined
              : (opts.storage as Pick<Storage, 'setItem'> | null),
        });
      } finally {
        broadcastingMute = false;
      }
    }
    emitStatus();
  }

  const setMuted = (muted: boolean): void => applyMutedState(muted, true);
  const toggleMute = (): boolean => {
    const next = !director.getMixState().muted;
    setMuted(next);
    return next;
  };

  const gestureUnlock = unlockAudioContextOnGesture((ev) => runUnlockAttempt(ev), {
    target: win,
    getContext: () => director.context,
    isSettled: () => director.context === null || isAudioContextSettled(director.context),
  });
  const unlock = (): void => gestureUnlock.trigger();
  const removeGestureListeners = (): void => gestureUnlock.dispose();

  const onKeyDown = (ev: Event): void => {
    if (inputs.disposed) return;
    const keyEv = ev as KeyboardEvent;
    if (!shouldToggleAudioDirectorMute(keyEv, doc)) return;
    keyEv.preventDefault?.();
    toggleMute();
  };
  win?.addEventListener?.('keydown', onKeyDown);

  const weatherCave = attachWeatherCaveEvents({
    win,
    doc,
    inputs,
    session,
    director,
    music,
    engines,
    allEngines,
    nowMs,
    emitStatus,
  });
  const worldActivity = attachWorldActivityEvents({
    win,
    doc,
    inputs,
    session,
    director,
    music,
    engines,
    nowMs,
    emitStatus,
  });
  const worldPoll = attachWorldPoll({
    app,
    inputs,
    session,
    music,
    engines,
    nowMs,
    triggerBloom,
  });
  const offRing = attachRingReset({
    app,
    inputs,
    session,
    music,
    engines,
    emitStatus,
  });

  const startPolling = (): void => {
    if (inputs.disposed) return;
    worldPoll.pollWorldState();
    if (pollMs > 0 && pollTimer === undefined) {
      pollTimer = setInterval(worldPoll.pollWorldState, pollMs);
    }
  };

  if (session.lightMod) {
    startPolling();
  } else if (opts.lightMod !== null) {
    void Promise.all([
      import('../shared/light-sample-shim.ts'),
      opts.worldgenMod === undefined
        ? import('./worldgen-height-shim.ts').catch(() => null)
        : Promise.resolve(opts.worldgenMod),
    ])
      .then(([l, w]) => {
        if (inputs.disposed) return;
        session.lightMod = l;
        session.lightScratch = l.createLightSample();
        session.worldgenMod = w;
        startPolling();
      })
      .catch((err: unknown) => {
        if (!inputs.disposed) obs.error(err, { where: 'audio-director.init' });
      });
  }

  const controller = createDirectorController({
    director,
    music,
    inputs,
    engines,
    getStatus,
    setMuted,
    toggleMute,
    triggerBloom,
    sampleNow: worldPoll.pollWorldState,
    unlock,
    stop(): void {
      if (inputs.disposed) return;
      inputs.disposed = true;
      loadingEngines.clear();
      failedEngines.clear();
      if (pollTimer !== undefined) {
        clearInterval(pollTimer);
        pollTimer = undefined;
      }
      safeCall(offCues);
      safeCall(offRing);
      worldPoll.detach();
      safeCall(() => a11ySub.stop());
      safeCall(() => muteSub.stop());
      removeGestureListeners();
      safeCall(() => win?.removeEventListener?.('keydown', onKeyDown));
      weatherCave.detach();
      worldActivity.detach();
      safeCall(() => doc?.removeEventListener?.(AUDIO_SOUNDSCAPE_STATE_EVENT, onSoundscapeState));
      for (const engine of allEngines) engine.stop();
      session.cachedSpec = undefined;
      session.cachedWorldCtx = null;
      music.stop();
      if (opts.disposeDirectorOnStop) {
        director.dispose();
      }
      safeCall(() => {
        releaseSharedContextBorrow?.();
        releaseSharedContextBorrow = null;
      });
      if (win && win[AUDIO_DIRECTOR_GLOBAL_KEY] === controller) {
        try {
          delete win[AUDIO_DIRECTOR_GLOBAL_KEY];
        } catch {
          win[AUDIO_DIRECTOR_GLOBAL_KEY] = undefined;
        }
      }
      dispatchDocEvent(doc, AUDIO_DIRECTOR_STATUS_EVENT, getStatus());
    },
  });

  if (win) {
    try {
      win[AUDIO_DIRECTOR_GLOBAL_KEY] = controller;
    } catch {
      // Ignore read-only window hosts.
    }
  }

  if (opts.initialGestureUnlocked) {
    unlock();
  } else {
    emitStatus();
  }

  return controller;
}

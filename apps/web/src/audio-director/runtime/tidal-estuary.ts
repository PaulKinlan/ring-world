import type { TidalEstuaryHandle, TidalEstuarySample, TidalEstuaryTargets } from '@arcward/audio';
import type { AudioA11yPreferences } from '../../audio/a11y-bridge.ts';
import {
  AUDIO_DIRECTOR_TIDAL_BUBBLE_COOLDOWN_MS,
  AUDIO_DIRECTOR_TIDAL_ESTUARY_BASE_GAIN,
  buildTidalEstuarySample,
  formatAudioDirectorTidalEstuaryStatus,
} from '../model/tidal-estuary.ts';
import { attachEngineIdleStop, type EngineContext, safeCall } from './context.ts';

export function createTidalEstuaryEngine({
  app,
  opts,
  inputs,
  director,
  nowMs,
  a11ySub,
  failedEngines,
  launchEngine,
  emitStatus,
}: EngineContext) {
  const state: {
    handle: TidalEstuaryHandle | null;
    active: boolean;
    targets: TidalEstuaryTargets | null;
  } = { handle: null, active: false, targets: null };
  const computeCurrentTidalEstuarySample = (
    prefs: AudioA11yPreferences = a11ySub.get(),
  ): TidalEstuarySample => {
    const mix = director.getMixState();
    const effectiveGain = mix.muted
      ? 0
      : AUDIO_DIRECTOR_TIDAL_ESTUARY_BASE_GAIN * prefs.ambienceGain * mix.duckFactors.ambience;
    return buildTidalEstuarySample({
      spec: app.spec,
      pos: inputs.lastPos,
      groundH: inputs.lastGroundH,
      aglM: inputs.lastAglM,
      heightM: inputs.lastHeightM,
      daylight: inputs.daylight,
      windSpeedMps: inputs.stormWindMps,
      stormIntensity: inputs.stormIntensity,
      caveEnclosure: inputs.caveEnclosure,
      gain: effectiveGain,
      reducedMotion: inputs.reducedMotion,
      monoAudio: mix.mono,
    });
  };

  const isTidalEstuarySampleActive = (sample: TidalEstuarySample): boolean =>
    sample.wetlandPresence > 0 &&
    sample.airDensity > 0 &&
    !sample.wrecked &&
    !sample.inOptionBWindow;

  const { idleStop, stop } = attachEngineIdleStop(inputs, state, emitStatus, (s) => {
    s.targets = null;
  });

  const syncTidalEstuaryParams = (prefs: AudioA11yPreferences = a11ySub.get()): void => {
    if (inputs.disposed) return;
    if (!state.handle) {
      if (inputs.unlocked) ensureTidalEstuaryStarted();
      return;
    }
    const sample = computeCurrentTidalEstuarySample(prefs);
    const prev = inputs.prevWetlandPresence;
    inputs.prevWetlandPresence = sample.wetlandPresence;
    try {
      state.targets = state.handle.setSample(sample);
    } catch {
      // Isolate worklet param port errors.
    }
    if (
      prev < 0.35 &&
      sample.wetlandPresence >= 0.55 &&
      !director.getMixState().muted &&
      !sample.wrecked &&
      !sample.inOptionBWindow &&
      sample.airDensity > 0
    ) {
      const now = nowMs();
      if (Number.isFinite(inputs.lastTidalBubbleMs) && now < inputs.lastTidalBubbleMs) {
        inputs.lastTidalBubbleMs = now - AUDIO_DIRECTOR_TIDAL_BUBBLE_COOLDOWN_MS;
      }
      if (now - inputs.lastTidalBubbleMs >= AUDIO_DIRECTOR_TIDAL_BUBBLE_COOLDOWN_MS) {
        inputs.lastTidalBubbleMs = now;
        try {
          state.handle.triggerMudBubble(inputs.reducedMotion ? 0.45 : 0.75, 0, 1);
        } catch {
          // Isolate mud-bubble port errors.
        }
      }
    }
    idleStop.syncActive(isTidalEstuarySampleActive(sample));
  };

  const ensureTidalEstuaryStarted = (): void => {
    launchEngine(
      'tidalEstuary',
      opts.startTidalEstuary,
      () => state.handle !== null,
      () => isTidalEstuarySampleActive(computeCurrentTidalEstuarySample()),
      (ctx, factory, isCustom) => {
        const dest = director.categoryInput('ambience') ?? director.masterOutput ?? null;
        const initialSample = computeCurrentTidalEstuarySample();
        try {
          const created = factory(ctx, dest, { initialSample });
          state.handle = created;
          state.active = true;
          state.targets = created.targets;
          inputs.prevWetlandPresence = initialSample.wetlandPresence;
          void Promise.resolve(created.ready)
            .then(() => {
              if (inputs.disposed) {
                safeCall(() => created.stop());
                return;
              }
              if (state.handle === created) {
                state.active = true;
                syncTidalEstuaryParams();
                emitStatus();
              }
            })
            .catch(() => {
              // Graceful fallback when AudioWorklet fails to load.
              if (!isCustom) failedEngines.add('tidalEstuary');
              if (state.handle === created) {
                idleStop.cancel();
                state.handle = null;
                state.active = false;
                state.targets = null;
                emitStatus();
              }
              safeCall(() => created.stop());
            });
        } catch {
          if (!isCustom) failedEngines.add('tidalEstuary');
          state.handle = null;
          state.active = false;
          state.targets = null;
        }
      },
    );
  };

  const status = () =>
    formatAudioDirectorTidalEstuaryStatus(
      state.active && !inputs.disposed,
      computeCurrentTidalEstuarySample(),
      state.targets,
    );
  const reset = () => {
    if (state.handle) {
      state.targets = null;
      try {
        state.handle.reset();
      } catch {
        // Isolate reset port errors.
      }
      syncTidalEstuaryParams();
    }
  };
  return {
    get handle() {
      return state.handle;
    },
    status,
    reset,
    stop,
    sample: computeCurrentTidalEstuarySample,
    sync: syncTidalEstuaryParams,
    ensureStarted: ensureTidalEstuaryStarted,
  };
}

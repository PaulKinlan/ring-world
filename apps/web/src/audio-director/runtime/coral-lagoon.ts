import type { CoralLagoonHandle, CoralLagoonSample, CoralLagoonTargets } from '@arcward/audio';
import type { AudioA11yPreferences } from '../../audio/a11y-bridge.ts';
import {
  AUDIO_DIRECTOR_CORAL_LAGOON_BASE_GAIN,
  AUDIO_DIRECTOR_CORAL_SHRIMP_COOLDOWN_MS,
  buildCoralLagoonSample,
  formatAudioDirectorCoralLagoonStatus,
} from '../model/coral-lagoon.ts';
import { attachEngineIdleStop, type EngineContext, safeCall } from './context.ts';

export function createCoralLagoonEngine({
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
    handle: CoralLagoonHandle | null;
    active: boolean;
    targets: CoralLagoonTargets | null;
  } = { handle: null, active: false, targets: null };
  const computeCurrentCoralLagoonSample = (
    prefs: AudioA11yPreferences = a11ySub.get(),
  ): CoralLagoonSample => {
    const mix = director.getMixState();
    const effectiveGain = mix.muted
      ? 0
      : AUDIO_DIRECTOR_CORAL_LAGOON_BASE_GAIN * prefs.ambienceGain * mix.duckFactors.ambience;
    return buildCoralLagoonSample({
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

  const isCoralLagoonSampleActive = (sample: CoralLagoonSample): boolean =>
    sample.lagoonPresence > 0 &&
    sample.airDensity > 0 &&
    !sample.wrecked &&
    !sample.inOptionBWindow;

  const { idleStop, stop } = attachEngineIdleStop(inputs, state, emitStatus, (s) => {
    s.targets = null;
  });

  const syncCoralLagoonParams = (prefs: AudioA11yPreferences = a11ySub.get()): void => {
    if (inputs.disposed) return;
    if (!state.handle) {
      if (inputs.unlocked) ensureCoralLagoonStarted();
      return;
    }
    const sample = computeCurrentCoralLagoonSample(prefs);
    const prev = inputs.prevLagoonPresence;
    inputs.prevLagoonPresence = sample.lagoonPresence;
    try {
      state.targets = state.handle.setSample(sample);
    } catch {
      // Isolate worklet param port errors.
    }
    if (
      prev < 0.35 &&
      sample.lagoonPresence >= 0.55 &&
      !director.getMixState().muted &&
      !sample.wrecked &&
      !sample.inOptionBWindow &&
      sample.airDensity > 0
    ) {
      const now = nowMs();
      if (Number.isFinite(inputs.lastCoralShrimpMs) && now < inputs.lastCoralShrimpMs) {
        inputs.lastCoralShrimpMs = now - AUDIO_DIRECTOR_CORAL_SHRIMP_COOLDOWN_MS;
      }
      if (now - inputs.lastCoralShrimpMs >= AUDIO_DIRECTOR_CORAL_SHRIMP_COOLDOWN_MS) {
        inputs.lastCoralShrimpMs = now;
        try {
          state.handle.triggerShrimpSnap(inputs.reducedMotion ? 0.45 : 0.72, 0, 1);
        } catch {
          // Isolate shrimp-snap port errors.
        }
      }
    }
    idleStop.syncActive(isCoralLagoonSampleActive(sample));
  };

  const ensureCoralLagoonStarted = (): void => {
    launchEngine(
      'coralLagoon',
      opts.startCoralLagoon,
      () => state.handle !== null,
      () => isCoralLagoonSampleActive(computeCurrentCoralLagoonSample()),
      (ctx, factory, isCustom) => {
        const dest = director.categoryInput('ambience') ?? director.masterOutput ?? null;
        const initialSample = computeCurrentCoralLagoonSample();
        try {
          const created = factory(ctx, dest, { initialSample });
          state.handle = created;
          state.active = true;
          state.targets = created.targets;
          inputs.prevLagoonPresence = initialSample.lagoonPresence;
          void Promise.resolve(created.ready)
            .then(() => {
              if (inputs.disposed) {
                safeCall(() => created.stop());
                return;
              }
              if (state.handle === created) {
                state.active = true;
                syncCoralLagoonParams();
                emitStatus();
              }
            })
            .catch(() => {
              // Graceful fallback when AudioWorklet fails to load.
              if (!isCustom) failedEngines.add('coralLagoon');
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
          if (!isCustom) failedEngines.add('coralLagoon');
          state.handle = null;
          state.active = false;
          state.targets = null;
        }
      },
    );
  };

  const status = () =>
    formatAudioDirectorCoralLagoonStatus(
      state.active && !inputs.disposed,
      computeCurrentCoralLagoonSample(),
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
      syncCoralLagoonParams();
    }
  };
  return {
    get handle() {
      return state.handle;
    },
    status,
    reset,
    stop,
    sample: computeCurrentCoralLagoonSample,
    sync: syncCoralLagoonParams,
    ensureStarted: ensureCoralLagoonStarted,
  };
}

import type {
  ExcavationBedHandle,
  ExcavationBedSample,
  ExcavationBedTargets,
} from '@arcward/audio';
import type { AudioA11yPreferences } from '../../audio/a11y-bridge.ts';
import {
  AUDIO_DIRECTOR_EXCAVATION_BASE_GAIN,
  buildExcavationBedSample,
  formatAudioDirectorExcavationStatus,
} from '../model/excavation.ts';
import { attachEngineIdleStop, type EngineContext, safeCall } from './context.ts';

export function createExcavationEngine({
  app,
  opts,
  inputs,
  director,
  a11ySub,
  failedEngines,
  launchEngine,
  emitStatus,
}: EngineContext) {
  const state: {
    handle: ExcavationBedHandle | null;
    active: boolean;
    targets: ExcavationBedTargets | null;
  } = { handle: null, active: false, targets: null };
  const computeCurrentExcavationSample = (
    prefs: AudioA11yPreferences = a11ySub.get(),
  ): ExcavationBedSample => {
    const mix = director.getMixState();
    const effectiveGain = mix.muted
      ? 0
      : AUDIO_DIRECTOR_EXCAVATION_BASE_GAIN * prefs.effectsGain * mix.duckFactors.footsteps;
    return buildExcavationBedSample({
      spec: app.spec,
      stratum: inputs.excavationStratum,
      digIntensity: inputs.excavationDigIntensity,
      depthM: inputs.excavationDepthM,
      gain: effectiveGain,
      reducedMotion: inputs.reducedMotion,
      monoAudio: mix.mono,
    });
  };

  const isExcavationSampleActive = (sample: ExcavationBedSample): boolean =>
    sample.digIntensity > 0;

  const { idleStop, stop } = attachEngineIdleStop(inputs, state, emitStatus, (s) => {
    s.targets = null;
  });

  const syncExcavationParams = (prefs: AudioA11yPreferences = a11ySub.get()): void => {
    if (inputs.disposed) return;
    if (!state.handle) {
      if (inputs.unlocked) ensureExcavationStarted();
      return;
    }
    const sample = computeCurrentExcavationSample(prefs);
    try {
      state.targets = state.handle.setSample(sample);
    } catch {
      // Isolate worklet param port errors.
    }
    idleStop.syncActive(isExcavationSampleActive(sample));
  };

  const ensureExcavationStarted = (force = false): void => {
    if (force && state.handle) idleStop.defer();
    launchEngine(
      'excavation',
      opts.startExcavation,
      () => state.handle !== null,
      force ? null : () => isExcavationSampleActive(computeCurrentExcavationSample()),
      (ctx, factory, isCustom) => {
        const dest = director.categoryInput('footsteps') ?? director.masterOutput ?? null;
        const initialSample = computeCurrentExcavationSample();
        try {
          const created = factory(ctx, dest, { initialSample });
          state.handle = created;
          state.active = true;
          state.targets = created.targets;
          void Promise.resolve(created.ready)
            .then(() => {
              if (inputs.disposed) {
                safeCall(() => created.stop());
                return;
              }
              if (state.handle === created) {
                state.active = true;
                syncExcavationParams();
                emitStatus();
              }
            })
            .catch(() => {
              // Graceful fallback when AudioWorklet fails to load.
              if (!isCustom) failedEngines.add('excavation');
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
          if (!isCustom) failedEngines.add('excavation');
          state.handle = null;
          state.active = false;
          state.targets = null;
        }
      },
    );
  };

  const status = () =>
    formatAudioDirectorExcavationStatus(
      state.active && !inputs.disposed,
      computeCurrentExcavationSample(),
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
      syncExcavationParams();
    }
  };
  return {
    get handle() {
      return state.handle;
    },
    status,
    reset,
    stop,

    sync: syncExcavationParams,
    ensureStarted: ensureExcavationStarted,
  };
}

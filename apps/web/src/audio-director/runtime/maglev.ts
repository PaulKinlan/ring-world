import type {
  TransitMaglevHandle,
  TransitMaglevSample,
  TransitMaglevTargets,
} from '@arcward/audio';
import type { AudioA11yPreferences } from '../../audio/a11y-bridge.ts';
import {
  AUDIO_DIRECTOR_MAGLEV_BASE_GAIN,
  buildTransitMaglevSample,
  formatAudioDirectorMaglevStatus,
} from '../model/maglev.ts';
import { attachEngineIdleStop, type EngineContext, safeCall } from './context.ts';

export function createMaglevEngine({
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
    handle: TransitMaglevHandle | null;
    active: boolean;
    targets: TransitMaglevTargets | null;
  } = { handle: null, active: false, targets: null };
  const computeCurrentMaglevSample = (
    prefs: AudioA11yPreferences = a11ySub.get(),
  ): TransitMaglevSample => {
    const mix = director.getMixState();
    const effectiveGain = mix.muted
      ? 0
      : AUDIO_DIRECTOR_MAGLEV_BASE_GAIN * prefs.effectsGain * mix.duckFactors.craft;
    return buildTransitMaglevSample({
      spec: app.spec,
      lineMode: inputs.maglevLineMode,
      speedMps: inputs.maglevSpeedMps,
      braking: inputs.maglevBraking,
      cabinPressurized: inputs.maglevCabinPressurized,
      gain: effectiveGain,
      reducedMotion: inputs.reducedMotion,
      monoAudio: mix.mono,
    });
  };

  const isMaglevSampleActive = (sample: TransitMaglevSample): boolean =>
    sample.speedMps > 0 || sample.braking > 0;

  const { idleStop, stop } = attachEngineIdleStop(inputs, state, emitStatus, (s) => {
    s.targets = null;
  });

  const syncMaglevParams = (prefs: AudioA11yPreferences = a11ySub.get()): void => {
    if (inputs.disposed) return;
    if (!state.handle) {
      if (inputs.unlocked) ensureMaglevStarted();
      return;
    }
    const sample = computeCurrentMaglevSample(prefs);
    try {
      state.targets = state.handle.setSample(sample);
    } catch {
      // Isolate worklet param port errors.
    }
    idleStop.syncActive(isMaglevSampleActive(sample));
  };

  const ensureMaglevStarted = (): void => {
    launchEngine(
      'maglev',
      opts.startMaglev,
      () => state.handle !== null,
      () => isMaglevSampleActive(computeCurrentMaglevSample()),
      (ctx, factory, isCustom) => {
        const dest = director.categoryInput('craft') ?? director.masterOutput ?? null;
        const initialSample = computeCurrentMaglevSample();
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
                syncMaglevParams();
                emitStatus();
              }
            })
            .catch(() => {
              // Graceful fallback when AudioWorklet fails to load.
              if (!isCustom) failedEngines.add('maglev');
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
          if (!isCustom) failedEngines.add('maglev');
          state.handle = null;
          state.active = false;
          state.targets = null;
        }
      },
    );
  };

  const status = () =>
    formatAudioDirectorMaglevStatus(
      state.active && !inputs.disposed,
      computeCurrentMaglevSample(),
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
      syncMaglevParams();
    }
  };
  return {
    get handle() {
      return state.handle;
    },
    status,
    reset,
    stop,

    sync: syncMaglevParams,
    ensureStarted: ensureMaglevStarted,
  };
}

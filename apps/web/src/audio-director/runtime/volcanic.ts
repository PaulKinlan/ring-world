import type {
  VolcanicGeothermalHandle,
  VolcanicGeothermalSample,
  VolcanicGeothermalTargets,
} from '@arcward/audio';
import type { AudioA11yPreferences } from '../../audio/a11y-bridge.ts';
import {
  AUDIO_DIRECTOR_VOLCANIC_BASE_GAIN,
  buildVolcanicGeothermalSample,
  formatAudioDirectorVolcanicStatus,
} from '../model/volcanic.ts';
import { attachEngineIdleStop, type EngineContext, safeCall } from './context.ts';

export function createVolcanicEngine({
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
    handle: VolcanicGeothermalHandle | null;
    active: boolean;
    targets: VolcanicGeothermalTargets | null;
  } = { handle: null, active: false, targets: null };
  const computeCurrentVolcanicSample = (
    prefs: AudioA11yPreferences = a11ySub.get(),
  ): VolcanicGeothermalSample => {
    const mix = director.getMixState();
    const effectiveGain = mix.muted
      ? 0
      : AUDIO_DIRECTOR_VOLCANIC_BASE_GAIN * prefs.ambienceGain * mix.duckFactors.ambience;
    return buildVolcanicGeothermalSample({
      spec: app.spec,
      pos: inputs.lastPos,
      altitudeM: inputs.lastHeightM,
      groundH: inputs.lastGroundH,
      windIntensity: inputs.windIntensity,
      stormIntensity: inputs.stormIntensity,
      gain: effectiveGain,
      reducedMotion: inputs.reducedMotion,
      monoAudio: mix.mono,
    });
  };

  const isVolcanicSampleActive = (sample: VolcanicGeothermalSample): boolean =>
    sample.airDensity > 0 &&
    !sample.wrecked &&
    !sample.inOptionBWindow &&
    !sample.submerged &&
    (sample.ventProximity > 0 || sample.springProximity > 0 || sample.calderaActivity > 0);

  const { idleStop, stop } = attachEngineIdleStop(inputs, state, emitStatus, (s) => {
    s.targets = null;
  });

  const syncVolcanicParams = (prefs: AudioA11yPreferences = a11ySub.get()): void => {
    if (inputs.disposed) return;
    if (!state.handle) {
      if (inputs.unlocked) ensureVolcanicStarted();
      return;
    }
    const sample = computeCurrentVolcanicSample(prefs);
    try {
      state.targets = state.handle.setSample(sample);
    } catch {
      // Isolate worklet param port errors.
    }
    idleStop.syncActive(isVolcanicSampleActive(sample));
  };

  const ensureVolcanicStarted = (): void => {
    launchEngine(
      'volcanic',
      opts.startVolcanic,
      () => state.handle !== null,
      () => isVolcanicSampleActive(computeCurrentVolcanicSample()),
      (ctx, factory, isCustom) => {
        const dest = director.categoryInput('ambience') ?? director.masterOutput ?? null;
        const initialSample = computeCurrentVolcanicSample();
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
                syncVolcanicParams();
                emitStatus();
              }
            })
            .catch(() => {
              // Graceful fallback when AudioWorklet fails to load.
              if (!isCustom) failedEngines.add('volcanic');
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
          if (!isCustom) failedEngines.add('volcanic');
          state.handle = null;
          state.active = false;
          state.targets = null;
        }
      },
    );
  };

  const status = () =>
    formatAudioDirectorVolcanicStatus(
      state.active && !inputs.disposed,
      computeCurrentVolcanicSample(),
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
      syncVolcanicParams();
    }
  };
  return {
    get handle() {
      return state.handle;
    },
    status,
    reset,
    stop,

    sync: syncVolcanicParams,
    ensureStarted: ensureVolcanicStarted,
  };
}

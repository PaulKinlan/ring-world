import type {
  BiomeAmbienceHandle,
  BiomeAmbienceSample,
  BiomeAmbienceTargets,
} from '@arcward/audio';
import type { AudioA11yPreferences } from '../../audio/a11y-bridge.ts';
import {
  AUDIO_DIRECTOR_BIOME_BASE_GAIN,
  buildBiomeAmbienceSample,
  formatAudioDirectorBiomeStatus,
} from '../model/biome.ts';
import { WIND_INTENSITY_FULL_MPS } from '../types.ts';
import { type EngineContext, safeCall } from './context.ts';

export function createBiomeEngine({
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
    handle: BiomeAmbienceHandle | null;
    active: boolean;
    targets: BiomeAmbienceTargets | null;
  } = { handle: null, active: false, targets: null };
  const computeCurrentBiomeSample = (
    prefs: AudioA11yPreferences = a11ySub.get(),
  ): BiomeAmbienceSample => {
    const mix = director.getMixState();
    const effectiveGain = mix.muted
      ? 0
      : AUDIO_DIRECTOR_BIOME_BASE_GAIN * prefs.ambienceGain * mix.duckFactors.soundscape;
    const effectiveWindMps =
      inputs.stormWindMps > 0
        ? inputs.stormWindMps
        : inputs.windIntensity * WIND_INTENSITY_FULL_MPS;
    return buildBiomeAmbienceSample({
      spec: app.spec,
      pos: inputs.lastPos,
      altitudeM: inputs.lastHeightM,
      groundH: inputs.lastGroundH,
      windSpeedMps: effectiveWindMps,
      daylight: inputs.daylight,
      gain: effectiveGain,
      reducedMotion: inputs.reducedMotion,
      monoAudio: mix.mono,
    });
  };

  const syncBiomeParams = (prefs: AudioA11yPreferences = a11ySub.get()): void => {
    if (inputs.disposed || !state.handle) return;
    const sample = computeCurrentBiomeSample(prefs);
    try {
      state.targets = state.handle.setSample(sample);
    } catch {
      // Isolate worklet param port errors.
    }
  };

  const ensureBiomeStarted = (): void => {
    launchEngine(
      'biome',
      opts.startBiome,
      () => state.handle !== null,
      null,
      (ctx, factory, isCustom) => {
        const dest = director.categoryInput('soundscape') ?? director.masterOutput ?? null;
        const initialSample = computeCurrentBiomeSample();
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
                syncBiomeParams();
                emitStatus();
              }
            })
            .catch(() => {
              // Graceful fallback when AudioWorklet fails to load.
              if (!isCustom) failedEngines.add('biome');
              if (state.handle === created) {
                state.handle = null;
                state.active = false;
                state.targets = null;
                emitStatus();
              }
              safeCall(() => created.stop());
            });
        } catch {
          if (!isCustom) failedEngines.add('biome');
          state.handle = null;
          state.active = false;
          state.targets = null;
        }
      },
    );
  };

  const stop = () => {
    if (state.handle) {
      const toStop = state.handle;
      state.handle = null;
      state.active = false;
      state.targets = null;
      safeCall(() => toStop.stop());
    }
  };
  const status = () =>
    formatAudioDirectorBiomeStatus(
      state.active && !inputs.disposed,
      computeCurrentBiomeSample(),
      state.targets,
    );
  const reset = () => {
    if (state.handle) {
      try {
        state.handle.reset();
      } catch {
        // Isolate reset port errors.
      }
      syncBiomeParams();
    }
  };
  return {
    get handle() {
      return state.handle;
    },
    status,
    reset,
    stop,

    sync: syncBiomeParams,
    ensureStarted: ensureBiomeStarted,
  };
}

import type {
  WaterAcousticsHandle,
  WaterAcousticsSample,
  WaterAcousticsTargets,
} from '@arcward/audio';
import type { AudioA11yPreferences } from '../../audio/a11y-bridge.ts';
import {
  AUDIO_DIRECTOR_WATER_BASE_GAIN,
  buildWaterAcousticsSample,
  formatAudioDirectorWaterStatus,
} from '../model/water.ts';
import { attachEngineIdleStop, type EngineContext, safeCall } from './context.ts';

export function createWaterEngine({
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
    handle: WaterAcousticsHandle | null;
    active: boolean;
    targets: WaterAcousticsTargets | null;
  } = { handle: null, active: false, targets: null };
  const computeCurrentWaterSample = (
    prefs: AudioA11yPreferences = a11ySub.get(),
  ): WaterAcousticsSample => {
    const mix = director.getMixState();
    const effectiveGain = mix.muted
      ? 0
      : AUDIO_DIRECTOR_WATER_BASE_GAIN * prefs.ambienceGain * mix.duckFactors.ambience;
    return buildWaterAcousticsSample({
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

  const isWaterSampleActive = (sample: WaterAcousticsSample): boolean =>
    sample.airDensity > 0 &&
    !sample.wrecked &&
    !sample.inOptionBWindow &&
    (sample.submerged || sample.shoreProximity > 0 || sample.cascadeProximity > 0);

  const { idleStop, stop } = attachEngineIdleStop(inputs, state, emitStatus, (s) => {
    s.targets = null;
  });

  const syncWaterParams = (prefs: AudioA11yPreferences = a11ySub.get()): void => {
    if (inputs.disposed) return;
    if (!state.handle) {
      if (inputs.unlocked) ensureWaterStarted();
      return;
    }
    const sample = computeCurrentWaterSample(prefs);
    try {
      state.targets = state.handle.setSample(sample);
    } catch {
      // Isolate worklet param port errors.
    }
    idleStop.syncActive(isWaterSampleActive(sample));
  };

  const ensureWaterStarted = (): void => {
    launchEngine(
      'water',
      opts.startWater,
      () => state.handle !== null,
      () => isWaterSampleActive(computeCurrentWaterSample()),
      (ctx, factory, isCustom) => {
        const dest = director.categoryInput('ambience') ?? director.masterOutput ?? null;
        const initialSample = computeCurrentWaterSample();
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
                syncWaterParams();
                emitStatus();
              }
            })
            .catch(() => {
              // Graceful fallback when AudioWorklet fails to load.
              if (!isCustom) failedEngines.add('water');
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
          if (!isCustom) failedEngines.add('water');
          state.handle = null;
          state.active = false;
          state.targets = null;
        }
      },
    );
  };

  const status = () =>
    formatAudioDirectorWaterStatus(
      state.active && !inputs.disposed,
      computeCurrentWaterSample(),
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
      syncWaterParams();
    }
  };
  return {
    get handle() {
      return state.handle;
    },
    status,
    reset,
    stop,

    sync: syncWaterParams,
    ensureStarted: ensureWaterStarted,
  };
}

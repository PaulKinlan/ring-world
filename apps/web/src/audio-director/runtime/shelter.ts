import type {
  ShelterHearthHandle,
  ShelterHearthSample,
  ShelterHearthTargets,
} from '@arcward/audio';
import type { AudioA11yPreferences } from '../../audio/a11y-bridge.ts';
import {
  AUDIO_DIRECTOR_SHELTER_BASE_GAIN,
  buildShelterHearthSample,
  formatAudioDirectorShelterStatus,
} from '../model/shelter.ts';
import { WIND_INTENSITY_FULL_MPS } from '../types.ts';
import { attachEngineIdleStop, type EngineContext, safeCall } from './context.ts';

export function createShelterEngine({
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
    handle: ShelterHearthHandle | null;
    active: boolean;
    targets: ShelterHearthTargets | null;
  } = { handle: null, active: false, targets: null };
  const computeCurrentShelterSample = (
    prefs: AudioA11yPreferences = a11ySub.get(),
  ): ShelterHearthSample => {
    const mix = director.getMixState();
    const effectiveGain = mix.muted
      ? 0
      : AUDIO_DIRECTOR_SHELTER_BASE_GAIN * prefs.ambienceGain * mix.duckFactors.ambience;
    return buildShelterHearthSample({
      spec: app.spec,
      pos: inputs.lastPos,
      altitudeM: inputs.lastHeightM,
      enclosure: inputs.shelterEnclosure,
      hearthLit: inputs.shelterHearthLit,
      hearthWarmth: inputs.shelterHearthWarmth,
      material: inputs.shelterMaterial,
      beaconLit: inputs.shelterBeaconLit,
      pressurized: inputs.shelterPressurized,
      exteriorWindMps: Math.max(
        inputs.stormWindMps,
        inputs.windIntensity * WIND_INTENSITY_FULL_MPS,
      ),
      exteriorRain: inputs.stormPrecipIntensity,
      gain: effectiveGain,
      reducedMotion: inputs.reducedMotion,
      monoAudio: mix.mono,
    });
  };

  const isShelterSampleActive = (sample: ShelterHearthSample): boolean =>
    !sample.wrecked &&
    !sample.inOptionBWindow &&
    !sample.submerged &&
    (sample.enclosure > 0 || sample.hearthLit || sample.hearthWarmth > 0 || sample.beaconLit) &&
    (sample.airDensity > 0 || sample.pressurized);

  const { idleStop, stop } = attachEngineIdleStop(inputs, state, emitStatus, (s) => {
    s.targets = null;
  });

  const syncShelterParams = (prefs: AudioA11yPreferences = a11ySub.get()): void => {
    if (inputs.disposed) return;
    if (!state.handle) {
      if (inputs.unlocked) ensureShelterStarted();
      return;
    }
    const sample = computeCurrentShelterSample(prefs);
    try {
      state.targets = state.handle.setSample(sample);
    } catch {
      // Isolate worklet param port errors.
    }
    idleStop.syncActive(isShelterSampleActive(sample));
  };

  const ensureShelterStarted = (): void => {
    launchEngine(
      'shelter',
      opts.startShelter,
      () => state.handle !== null,
      () => isShelterSampleActive(computeCurrentShelterSample()),
      (ctx, factory, isCustom) => {
        const dest = director.categoryInput('ambience') ?? director.masterOutput ?? null;
        const initialSample = computeCurrentShelterSample();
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
                syncShelterParams();
                emitStatus();
              }
            })
            .catch(() => {
              // Graceful fallback when AudioWorklet fails to load.
              if (!isCustom) failedEngines.add('shelter');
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
          if (!isCustom) failedEngines.add('shelter');
          state.handle = null;
          state.active = false;
          state.targets = null;
        }
      },
    );
  };

  const status = () =>
    formatAudioDirectorShelterStatus(
      state.active && !inputs.disposed,
      computeCurrentShelterSample(),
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
      syncShelterParams();
    }
  };
  return {
    get handle() {
      return state.handle;
    },
    status,
    reset,
    stop,

    sync: syncShelterParams,
    ensureStarted: ensureShelterStarted,
  };
}

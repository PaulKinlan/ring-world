import type { SoaringWindHandle, SoaringWindSample, SoaringWindTargets } from '@arcward/audio';
import type { AudioA11yPreferences } from '../../audio/a11y-bridge.ts';
import {
  AUDIO_DIRECTOR_SOARING_WIND_BASE_GAIN,
  buildSoaringWindSample,
  formatAudioDirectorSoaringWindStatus,
} from '../model/soaring-wind.ts';
import { attachEngineIdleStop, type EngineContext, safeCall } from './context.ts';

export function createSoaringWindEngine({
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
    handle: SoaringWindHandle | null;
    active: boolean;
    targets: SoaringWindTargets | null;
  } = { handle: null, active: false, targets: null };
  const computeCurrentSoaringWindSample = (
    prefs: AudioA11yPreferences = a11ySub.get(),
  ): SoaringWindSample => {
    const mix = director.getMixState();
    const effectiveGain = mix.muted
      ? 0
      : AUDIO_DIRECTOR_SOARING_WIND_BASE_GAIN * prefs.effectsGain * mix.duckFactors.craft;
    const airborne =
      inputs.craftMounted || (!inputs.traversalGrounded && inputs.traversalMode !== 'walk');
    const airspeedMps = inputs.craftMounted
      ? inputs.craftSpeedMps
      : airborne
        ? inputs.traversalSpeedMps
        : 0;
    const bankRad =
      inputs.soaringBankOverride !== null ? inputs.soaringBankOverride : inputs.traversalBankRad;
    return buildSoaringWindSample({
      spec: app.spec,
      airborne,
      airspeedMps,
      altitudeM: inputs.lastHeightM,
      craftAirDensity: inputs.craftAirDensity,
      verticalSpeedMps: inputs.traversalVerticalMps,
      daylight: inputs.daylight,
      stormIntensity: inputs.stormIntensity,
      explicitThermalLift: inputs.soaringThermalOverride,
      explicitCloudMoisture: inputs.soaringCloudOverride,
      bankRad,
      gain: effectiveGain,
      reducedMotion: inputs.reducedMotion,
      monoAudio: mix.mono,
    });
  };

  const isSoaringWindSampleActive = (sample: SoaringWindSample): boolean =>
    sample.airDensity > 0 &&
    (sample.airspeedMps > 0 || sample.thermalLift > 0 || sample.cloudMoisture > 0);

  const { idleStop, stop } = attachEngineIdleStop(inputs, state, emitStatus, (s) => {
    s.targets = null;
  });

  const syncSoaringWindParams = (prefs: AudioA11yPreferences = a11ySub.get()): void => {
    if (inputs.disposed) return;
    if (!state.handle) {
      if (inputs.unlocked) ensureSoaringWindStarted();
      return;
    }
    const sample = computeCurrentSoaringWindSample(prefs);
    try {
      state.targets = state.handle.setSample(sample);
    } catch {
      // Isolate worklet param port errors.
    }
    idleStop.syncActive(isSoaringWindSampleActive(sample));
  };

  const ensureSoaringWindStarted = (): void => {
    launchEngine(
      'soaringWind',
      opts.startSoaringWind,
      () => state.handle !== null,
      () => isSoaringWindSampleActive(computeCurrentSoaringWindSample()),
      (ctx, factory, isCustom) => {
        const dest = director.categoryInput('craft') ?? director.masterOutput ?? null;
        const initialSample = computeCurrentSoaringWindSample();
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
                syncSoaringWindParams();
                emitStatus();
              }
            })
            .catch(() => {
              // Graceful fallback when AudioWorklet fails to load.
              if (!isCustom) failedEngines.add('soaringWind');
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
          if (!isCustom) failedEngines.add('soaringWind');
          state.handle = null;
          state.active = false;
          state.targets = null;
        }
      },
    );
  };

  const status = () =>
    formatAudioDirectorSoaringWindStatus(
      state.active && !inputs.disposed,
      computeCurrentSoaringWindSample(),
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
      syncSoaringWindParams();
    }
  };
  return {
    get handle() {
      return state.handle;
    },
    get targets() {
      return state.targets;
    },
    status,
    reset,
    stop,
    sample: computeCurrentSoaringWindSample,
    sync: syncSoaringWindParams,
    ensureStarted: ensureSoaringWindStarted,
  };
}

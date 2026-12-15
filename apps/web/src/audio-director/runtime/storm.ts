import type { StormFrontAudioHandle, WeatherAudioParams } from '@arcward/audio';
import type { AudioA11yPreferences } from '../../audio/a11y-bridge.ts';
import { AUDIO_DIRECTOR_STORM_BASE_GAIN } from '../model/storm.ts';
import { attachEngineIdleStop, type EngineContext, safeCall } from './context.ts';

export function createStormEngine({
  app,
  opts,
  inputs,
  director,
  a11ySub,
  failedEngines,
  launchEngine,
  emitStatus,
}: EngineContext) {
  const state: { handle: StormFrontAudioHandle | null; active: boolean } = {
    handle: null,
    active: false,
  };
  const getSpecAirDensity = (): number => {
    const raw = app.spec?.atmosphere?.density;
    return typeof raw === 'number' && Number.isFinite(raw) ? Math.max(0, Math.min(4, raw)) : 1;
  };

  const shouldActivateStorm = (): boolean => {
    const specDensity = getSpecAirDensity();
    const effectiveAirDensity = specDensity <= 0.01 ? 0 : inputs.stormAirDensity;
    return (
      effectiveAirDensity > 0.01 &&
      (inputs.stormPrecipIntensity > 0 ||
        inputs.stormIntensity > 0.01 ||
        inputs.stormWindMps > 0.5 ||
        inputs.stormCellDistM < 20_000)
    );
  };

  const { idleStop, stop } = attachEngineIdleStop(inputs, state, emitStatus);

  const syncStormParams = (prefs: AudioA11yPreferences = a11ySub.get()): void => {
    if (inputs.disposed) return;
    if (!state.handle) {
      if (inputs.unlocked) ensureStormStarted();
      return;
    }
    const mix = director.getMixState();
    const specDensity = getSpecAirDensity();
    const effectiveAirDensity = specDensity <= 0.01 ? 0 : inputs.stormAirDensity;
    const effectiveGain = mix.muted
      ? 0
      : AUDIO_DIRECTOR_STORM_BASE_GAIN * prefs.effectsGain * mix.duckFactors.weather;
    const patch: Partial<WeatherAudioParams> = {
      precipitation: inputs.stormPrecipitation,
      intensity: effectiveAirDensity <= 0.01 ? 0 : inputs.stormPrecipIntensity,
      windSpeedMps: inputs.stormWindMps,
      airDensity: effectiveAirDensity,
      shelter: inputs.enclosure,
      gain: effectiveGain,
      reducedMotion: inputs.reducedMotion,
      mono: mix.mono,
    };
    try {
      state.handle.setParams(patch);
    } catch {
      // Isolate worklet param port errors.
    }
    idleStop.syncActive(shouldActivateStorm());
  };

  const ensureStormStarted = (force = false): void => {
    if (force && state.handle) idleStop.defer();
    launchEngine(
      'storm',
      opts.startStorm,
      () => state.handle !== null,
      force ? null : shouldActivateStorm,
      (ctx, factory, isCustom) => {
        const dest = director.categoryInput('weather') ?? director.masterOutput ?? null;
        const prefs = a11ySub.get();
        const mix = director.getMixState();
        const specDensity = getSpecAirDensity();
        const effectiveAirDensity = specDensity <= 0.01 ? 0 : inputs.stormAirDensity;
        try {
          const created = factory(ctx, dest, {
            initialParams: {
              precipitation: inputs.stormPrecipitation,
              intensity: effectiveAirDensity <= 0.01 ? 0 : inputs.stormPrecipIntensity,
              windSpeedMps: inputs.stormWindMps,
              airDensity: effectiveAirDensity,
              shelter: inputs.enclosure,
              gain: mix.muted
                ? 0
                : AUDIO_DIRECTOR_STORM_BASE_GAIN * prefs.effectsGain * mix.duckFactors.weather,
              reducedMotion: inputs.reducedMotion,
              mono: mix.mono,
            },
          });
          state.handle = created;
          state.active = true;
          void Promise.resolve(created.ready)
            .then(() => {
              if (inputs.disposed) {
                safeCall(() => created.stop());
                return;
              }
              if (state.handle === created) {
                state.active = true;
                syncStormParams();
                emitStatus();
              }
            })
            .catch(() => {
              // Graceful fallback when AudioWorklet fails to load.
              if (!isCustom) failedEngines.add('storm');
              if (state.handle === created) {
                idleStop.cancel();
                state.handle = null;
                state.active = false;
                emitStatus();
              }
              safeCall(() => created.stop());
            });
        } catch {
          if (!isCustom) failedEngines.add('storm');
          state.handle = null;
          state.active = false;
        }
      },
    );
  };

  const status = () => ({
    active: state.active && !inputs.disposed,
    precipitation: inputs.stormPrecipitation,
    intensity: inputs.stormAirDensity <= 0.01 ? 0 : inputs.stormPrecipIntensity,
    windSpeedMps: inputs.stormWindMps,
    stormCellDistM: inputs.stormCellDistM,
    airDensity: getSpecAirDensity() <= 0.01 ? 0 : inputs.stormAirDensity,
  });
  const reset = () => {
    if (state.handle) {
      try {
        state.handle.reset();
      } catch {
        // Isolate reset port errors.
      }
      syncStormParams();
    }
  };
  return {
    get handle() {
      return state.handle;
    },
    status,
    reset,
    stop,
    getSpecAirDensity,
    sync: syncStormParams,
    ensureStarted: ensureStormStarted,
  };
}

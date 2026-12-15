import type { HabitatAcousticsHandle, HabitatAcousticsParams } from '@arcward/audio';
import type { AudioA11yPreferences } from '../../audio/a11y-bridge.ts';
import {
  AUDIO_DIRECTOR_HABITAT_BASE_GAIN,
  deriveHabitatBiomeMix,
  ringSpecToHabitatRing,
} from '../model/habitat.ts';
import { attachEngineIdleStop, type EngineContext, safeCall } from './context.ts';

export function createHabitatEngine({
  app,
  opts,
  inputs,
  director,
  a11ySub,
  failedEngines,
  launchEngine,
  emitStatus,
}: EngineContext) {
  const state: { handle: HabitatAcousticsHandle | null; active: boolean } = {
    handle: null,
    active: false,
  };
  const { idleStop, stop } = attachEngineIdleStop(inputs, state, emitStatus);
  const readSpecAirDensity = (): number => {
    const raw = app.spec?.atmosphere?.density;
    return typeof raw === 'number' && Number.isFinite(raw) ? raw : 1;
  };
  const syncHabitatParams = (prefs: AudioA11yPreferences = a11ySub.get()): void => {
    if (inputs.disposed) return;
    if (!state.handle) {
      if (inputs.unlocked) ensureHabitatStarted();
      return;
    }
    const mix = director.getMixState();
    const effectiveGain = mix.muted
      ? 0
      : AUDIO_DIRECTOR_HABITAT_BASE_GAIN * prefs.ambienceGain * mix.duckFactors.ambience;
    const biomeMix = deriveHabitatBiomeMix(
      inputs.lastGroundH,
      inputs.lastAglM,
      app.spec?.oceanFraction,
    );
    const airDensity = readSpecAirDensity();
    const patch: Partial<HabitatAcousticsParams> = {
      gain: effectiveGain,
      biome: biomeMix.biome,
      forestCanopy: biomeMix.forestCanopy,
      meadowOpenness: biomeMix.meadowOpenness,
      coastProximity: biomeMix.coastProximity,
      aglM: inputs.lastAglM,
      heightM: inputs.lastHeightM,
      daylight: inputs.daylight,
      stormIntensity: inputs.stormIntensity,
      airDensity,
      reducedMotion: inputs.reducedMotion,
      mono: mix.mono,
    };
    try {
      state.handle.setParams(patch);
    } catch {
      // Isolate worklet param port errors.
    }
    idleStop.syncActive(airDensity > 0.01);
  };

  const ensureHabitatStarted = (): void => {
    launchEngine(
      'habitat',
      opts.startHabitat,
      () => state.handle !== null,
      () => readSpecAirDensity() > 0.01,
      (ctx, factory, isCustom) => {
        const dest = director.categoryInput('ambience') ?? director.masterOutput ?? null;
        const prefs = a11ySub.get();
        const mix = director.getMixState();
        const biomeMix = deriveHabitatBiomeMix(
          inputs.lastGroundH,
          inputs.lastAglM,
          app.spec?.oceanFraction,
        );
        const airDensity =
          typeof app.spec?.atmosphere?.density === 'number' &&
          Number.isFinite(app.spec.atmosphere.density)
            ? app.spec.atmosphere.density
            : 1;
        try {
          const created = factory(ctx, dest, {
            ring: ringSpecToHabitatRing(app.spec),
            initialParams: {
              gain: mix.muted
                ? 0
                : AUDIO_DIRECTOR_HABITAT_BASE_GAIN * prefs.ambienceGain * mix.duckFactors.ambience,
              biome: biomeMix.biome,
              forestCanopy: biomeMix.forestCanopy,
              meadowOpenness: biomeMix.meadowOpenness,
              coastProximity: biomeMix.coastProximity,
              aglM: inputs.lastAglM,
              heightM: inputs.lastHeightM,
              daylight: inputs.daylight,
              stormIntensity: inputs.stormIntensity,
              airDensity,
              reducedMotion: inputs.reducedMotion,
              mono: mix.mono,
            },
          });
          state.handle = created;
          inputs.habitatProfile = created.profile;
          state.active = true;
          void Promise.resolve(created.ready)
            .then(() => {
              if (inputs.disposed) {
                safeCall(() => created.stop());
                return;
              }
              if (state.handle === created) {
                state.active = true;
                syncHabitatParams();
                emitStatus();
              }
            })
            .catch(() => {
              // Graceful fallback when AudioWorklet fails to load (incognito/headless/CSP).
              if (!isCustom) failedEngines.add('habitat');
              if (state.handle === created) {
                idleStop.cancel();
                state.handle = null;
                state.active = false;
                emitStatus();
              }
              safeCall(() => created.stop());
            });
        } catch {
          if (!isCustom) failedEngines.add('habitat');
          state.handle = null;
          state.active = false;
        }
      },
    );
  };

  const status = () => ({
    active: state.active && !inputs.disposed,
    isEnclosedCylinder: inputs.habitatProfile.isEnclosedCylinder,
    rt60S: inputs.habitatProfile.rt60S,
    aglM: inputs.lastAglM,
    stormIntensity: inputs.stormIntensity,
    reducedMotion: inputs.reducedMotion,
  });
  return {
    get handle() {
      return state.handle;
    },
    status,
    stop,
    sync: syncHabitatParams,
    ensureStarted: ensureHabitatStarted,
  };
}

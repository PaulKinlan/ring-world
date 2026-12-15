import type {
  AlpineGlacierHandle,
  AlpineGlacierSample,
  AlpineGlacierTargets,
} from '@arcward/audio';
import type { AudioA11yPreferences } from '../../audio/a11y-bridge.ts';
import {
  AUDIO_DIRECTOR_GLACIER_BASE_GAIN,
  buildAlpineGlacierSample,
  formatAudioDirectorGlacierStatus,
} from '../model/glacier.ts';
import { WIND_INTENSITY_FULL_MPS } from '../types.ts';
import { attachEngineIdleStop, type EngineContext, safeCall } from './context.ts';

export function createGlacierEngine({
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
    handle: AlpineGlacierHandle | null;
    active: boolean;
    targets: AlpineGlacierTargets | null;
  } = { handle: null, active: false, targets: null };
  const computeCurrentGlacierSample = (
    prefs: AudioA11yPreferences = a11ySub.get(),
  ): AlpineGlacierSample => {
    const mix = director.getMixState();
    const effectiveGain = mix.muted
      ? 0
      : AUDIO_DIRECTOR_GLACIER_BASE_GAIN * prefs.ambienceGain * mix.duckFactors.ambience;
    const effectiveWindMps =
      inputs.stormWindMps > 0
        ? inputs.stormWindMps
        : inputs.windIntensity * WIND_INTENSITY_FULL_MPS;
    return buildAlpineGlacierSample({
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

  const isGlacierSampleActive = (sample: AlpineGlacierSample): boolean =>
    sample.airDensity > 0 &&
    !sample.wrecked &&
    !sample.inOptionBWindow &&
    !sample.submerged &&
    (sample.iceCoverage > 0 || sample.calvingProximity > 0);

  const { idleStop, stop } = attachEngineIdleStop(inputs, state, emitStatus, (s) => {
    s.targets = null;
  });

  const syncGlacierParams = (prefs: AudioA11yPreferences = a11ySub.get()): void => {
    if (inputs.disposed) return;
    if (!state.handle) {
      if (inputs.unlocked) ensureGlacierStarted();
      return;
    }
    const sample = computeCurrentGlacierSample(prefs);
    try {
      state.targets = state.handle.setSample(sample);
    } catch {
      // Isolate worklet param port errors.
    }
    idleStop.syncActive(isGlacierSampleActive(sample));
  };

  const ensureGlacierStarted = (): void => {
    launchEngine(
      'glacier',
      opts.startGlacier,
      () => state.handle !== null,
      () => isGlacierSampleActive(computeCurrentGlacierSample()),
      (ctx, factory, isCustom) => {
        const dest = director.categoryInput('ambience') ?? director.masterOutput ?? null;
        const initialSample = computeCurrentGlacierSample();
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
                syncGlacierParams();
                emitStatus();
              }
            })
            .catch(() => {
              // Graceful fallback when AudioWorklet fails to load.
              if (!isCustom) failedEngines.add('glacier');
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
          if (!isCustom) failedEngines.add('glacier');
          state.handle = null;
          state.active = false;
          state.targets = null;
        }
      },
    );
  };

  const status = () =>
    formatAudioDirectorGlacierStatus(
      state.active && !inputs.disposed,
      computeCurrentGlacierSample(),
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
      syncGlacierParams();
    }
  };
  return {
    get handle() {
      return state.handle;
    },
    status,
    reset,
    stop,

    sync: syncGlacierParams,
    ensureStarted: ensureGlacierStarted,
  };
}

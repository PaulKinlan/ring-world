import type { DesertCanyonHandle, DesertCanyonSample, DesertCanyonTargets } from '@arcward/audio';
import type { AudioA11yPreferences } from '../../audio/a11y-bridge.ts';
import {
  AUDIO_DIRECTOR_DESERT_BASE_GAIN,
  buildDesertCanyonSample,
  formatAudioDirectorDesertStatus,
} from '../model/desert.ts';
import { WIND_INTENSITY_FULL_MPS } from '../types.ts';
import { attachEngineIdleStop, type EngineContext, safeCall } from './context.ts';

export function createDesertEngine({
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
    handle: DesertCanyonHandle | null;
    active: boolean;
    targets: DesertCanyonTargets | null;
  } = { handle: null, active: false, targets: null };
  const computeCurrentDesertSample = (
    prefs: AudioA11yPreferences = a11ySub.get(),
  ): DesertCanyonSample => {
    const mix = director.getMixState();
    const effectiveGain = mix.muted
      ? 0
      : AUDIO_DIRECTOR_DESERT_BASE_GAIN * prefs.ambienceGain * mix.duckFactors.ambience;
    const effectiveWindMps =
      inputs.stormWindMps > 0
        ? inputs.stormWindMps
        : inputs.windIntensity * WIND_INTENSITY_FULL_MPS;
    return buildDesertCanyonSample({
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

  const isDesertSampleActive = (sample: DesertCanyonSample): boolean =>
    sample.airDensity > 0 &&
    !sample.wrecked &&
    !sample.inOptionBWindow &&
    !sample.submerged &&
    (sample.duneProximity > 0 || sample.slotEnclosure > 0);

  const { idleStop, stop } = attachEngineIdleStop(inputs, state, emitStatus, (s) => {
    s.targets = null;
  });

  const syncDesertParams = (prefs: AudioA11yPreferences = a11ySub.get()): void => {
    if (inputs.disposed) return;
    if (!state.handle) {
      if (inputs.unlocked) ensureDesertStarted();
      return;
    }
    const sample = computeCurrentDesertSample(prefs);
    try {
      state.targets = state.handle.setSample(sample);
    } catch {
      // Isolate worklet param port errors.
    }
    idleStop.syncActive(isDesertSampleActive(sample));
  };

  const ensureDesertStarted = (): void => {
    launchEngine(
      'desert',
      opts.startDesert,
      () => state.handle !== null,
      () => isDesertSampleActive(computeCurrentDesertSample()),
      (ctx, factory, isCustom) => {
        const dest = director.categoryInput('ambience') ?? director.masterOutput ?? null;
        const initialSample = computeCurrentDesertSample();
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
                syncDesertParams();
                emitStatus();
              }
            })
            .catch(() => {
              // Graceful fallback when AudioWorklet fails to load.
              if (!isCustom) failedEngines.add('desert');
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
          if (!isCustom) failedEngines.add('desert');
          state.handle = null;
          state.active = false;
          state.targets = null;
        }
      },
    );
  };

  const status = () =>
    formatAudioDirectorDesertStatus(
      state.active && !inputs.disposed,
      computeCurrentDesertSample(),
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
      syncDesertParams();
    }
  };
  return {
    get handle() {
      return state.handle;
    },
    status,
    reset,
    stop,

    sync: syncDesertParams,
    ensureStarted: ensureDesertStarted,
  };
}

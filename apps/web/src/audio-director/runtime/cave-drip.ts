import type { CaveDripHandle, CaveDripSample, CaveDripTargets } from '@arcward/audio';
import type { AudioA11yPreferences } from '../../audio/a11y-bridge.ts';
import {
  AUDIO_DIRECTOR_CAVE_DRIP_BASE_GAIN,
  formatAudioDirectorCaveDripStatus,
} from '../model/cave-drip.ts';
import { buildCaveDripSample } from '../types.ts';
import { attachEngineIdleStop, type EngineContext, safeCall } from './context.ts';

export function createCaveDripEngine({
  app,
  opts,
  inputs,
  director,
  a11ySub,
  failedEngines,
  launchEngine,
  emitStatus,
}: EngineContext) {
  const state: { handle: CaveDripHandle | null; active: boolean; targets: CaveDripTargets | null } =
    { handle: null, active: false, targets: null };
  const computeCurrentCaveDripSample = (
    prefs: AudioA11yPreferences = a11ySub.get(),
  ): CaveDripSample => {
    const mix = director.getMixState();
    const effectiveGain = mix.muted
      ? 0
      : AUDIO_DIRECTOR_CAVE_DRIP_BASE_GAIN * prefs.ambienceGain * mix.duckFactors.ambience;
    return buildCaveDripSample({
      spec: app.spec,
      pos: inputs.lastPos,
      enclosure: inputs.caveEnclosure,
      depthM: inputs.caveDepthM,
      wetness: inputs.caveWetness,
      flooded: inputs.caveFlooded,
      caveTheme: inputs.caveThemeOverride,
      caveKind: inputs.caveKindOverride,
      gain: effectiveGain,
      reducedMotion: inputs.reducedMotion,
      monoAudio: mix.mono,
    });
  };

  const isCaveDripSampleActive = (sample: CaveDripSample): boolean =>
    sample.enclosure > 0 && sample.airDensity > 0 && !sample.inOptionBWindow;

  const { idleStop, stop } = attachEngineIdleStop(inputs, state, emitStatus, (s) => {
    s.targets = null;
  });

  const syncCaveDripParams = (prefs: AudioA11yPreferences = a11ySub.get()): void => {
    if (inputs.disposed) return;
    if (!state.handle) {
      if (inputs.unlocked) ensureCaveDripStarted();
      return;
    }
    const sample = computeCurrentCaveDripSample(prefs);
    try {
      state.targets = state.handle.setSample(sample);
    } catch {
      // Isolate worklet param port errors.
    }
    idleStop.syncActive(isCaveDripSampleActive(sample));
  };

  const ensureCaveDripStarted = (): void => {
    launchEngine(
      'caveDrip',
      opts.startCaveDrip,
      () => state.handle !== null,
      () => isCaveDripSampleActive(computeCurrentCaveDripSample()),
      (ctx, factory, isCustom) => {
        const dest = director.categoryInput('ambience') ?? director.masterOutput ?? null;
        const initialSample = computeCurrentCaveDripSample();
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
                syncCaveDripParams();
                emitStatus();
              }
            })
            .catch(() => {
              // Graceful fallback when AudioWorklet fails to load.
              if (!isCustom) failedEngines.add('caveDrip');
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
          if (!isCustom) failedEngines.add('caveDrip');
          state.handle = null;
          state.active = false;
          state.targets = null;
        }
      },
    );
  };

  const status = () =>
    formatAudioDirectorCaveDripStatus(
      state.active && !inputs.disposed,
      computeCurrentCaveDripSample(),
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
      syncCaveDripParams();
    }
  };
  return {
    get handle() {
      return state.handle;
    },
    status,
    reset,
    stop,

    sync: syncCaveDripParams,
    ensureStarted: ensureCaveDripStarted,
  };
}

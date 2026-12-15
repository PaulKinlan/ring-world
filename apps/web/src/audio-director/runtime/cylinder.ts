import type {
  CylinderResonanceHandle,
  CylinderResonanceSample,
  CylinderResonanceTargets,
} from '@arcward/audio';
import type { AudioA11yPreferences } from '../../audio/a11y-bridge.ts';
import {
  AUDIO_DIRECTOR_CYLINDER_BASE_GAIN,
  buildCylinderResonanceSample,
  formatAudioDirectorCylinderStatus,
} from '../model/cylinder.ts';
import { attachEngineIdleStop, type EngineContext, safeCall } from './context.ts';

export function createCylinderEngine({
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
    handle: CylinderResonanceHandle | null;
    active: boolean;
    targets: CylinderResonanceTargets | null;
  } = { handle: null, active: false, targets: null };
  const computeCurrentCylinderSample = (
    prefs: AudioA11yPreferences = a11ySub.get(),
  ): CylinderResonanceSample => {
    const mix = director.getMixState();
    const effectiveGain = mix.muted
      ? 0
      : AUDIO_DIRECTOR_CYLINDER_BASE_GAIN * prefs.ambienceGain * mix.duckFactors.ambience;
    return buildCylinderResonanceSample({
      spec: app.spec,
      pos: inputs.lastPos,
      altitudeM: inputs.lastHeightM,
      gain: effectiveGain,
      reducedMotion: inputs.reducedMotion,
      monoAudio: mix.mono,
    });
  };

  const isCylinderSampleActive = (sample: CylinderResonanceSample): boolean =>
    sample.ends === 'caps' && sample.airDensity > 0 && !sample.wrecked;

  const { idleStop, stop } = attachEngineIdleStop(inputs, state, emitStatus, (s) => {
    s.targets = null;
  });

  const syncCylinderParams = (prefs: AudioA11yPreferences = a11ySub.get()): void => {
    if (inputs.disposed) return;
    if (!state.handle) {
      if (inputs.unlocked) ensureCylinderStarted();
      return;
    }
    const sample = computeCurrentCylinderSample(prefs);
    try {
      state.targets = state.handle.setSample(sample);
    } catch {
      // Isolate worklet param port errors.
    }
    idleStop.syncActive(isCylinderSampleActive(sample));
  };

  const ensureCylinderStarted = (): void => {
    launchEngine(
      'cylinder',
      opts.startCylinder,
      () => state.handle !== null,
      () => isCylinderSampleActive(computeCurrentCylinderSample()),
      (ctx, factory, isCustom) => {
        const dest = director.categoryInput('ambience') ?? director.masterOutput ?? null;
        const initialSample = computeCurrentCylinderSample();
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
                syncCylinderParams();
                emitStatus();
              }
            })
            .catch(() => {
              // Graceful fallback when AudioWorklet fails to load.
              if (!isCustom) failedEngines.add('cylinder');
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
          if (!isCustom) failedEngines.add('cylinder');
          state.handle = null;
          state.active = false;
          state.targets = null;
        }
      },
    );
  };

  const status = () =>
    formatAudioDirectorCylinderStatus(
      state.active && !inputs.disposed,
      computeCurrentCylinderSample(),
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
      syncCylinderParams();
    }
  };
  return {
    get handle() {
      return state.handle;
    },
    status,
    reset,
    stop,

    sync: syncCylinderParams,
    ensureStarted: ensureCylinderStarted,
  };
}

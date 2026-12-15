import type { BuildersGateHandle, BuildersGateSample, BuildersGateTargets } from '@arcward/audio';
import type { AudioA11yPreferences } from '../../audio/a11y-bridge.ts';
import {
  AUDIO_DIRECTOR_BUILDERS_GATE_BASE_GAIN,
  buildBuildersGateSample,
  formatAudioDirectorBuildersGateStatus,
} from '../model/builders-gate.ts';
import { attachEngineIdleStop, type EngineContext, safeCall } from './context.ts';

export function createBuildersGateEngine({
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
    handle: BuildersGateHandle | null;
    active: boolean;
    targets: BuildersGateTargets | null;
  } = { handle: null, active: false, targets: null };
  const computeCurrentBuildersGateSample = (
    prefs: AudioA11yPreferences = a11ySub.get(),
  ): BuildersGateSample => {
    const mix = director.getMixState();
    const effectiveGain = mix.muted
      ? 0
      : AUDIO_DIRECTOR_BUILDERS_GATE_BASE_GAIN * prefs.ambienceGain * mix.duckFactors.ambience;
    return buildBuildersGateSample({
      spec: app.spec,
      altitudeM: inputs.lastHeightM,
      phase: inputs.buildersGatePhase,
      craftMounted: inputs.craftMounted,
      craftRegime: inputs.craftRegime,
      craftSpeedMps: inputs.craftSpeedMps,
      craftAirDensity: inputs.craftAirDensity,
      rcsAuthority: inputs.craftRcsAuthority,
      orbitalHandoffReady: inputs.craftOrbitalHandoffReady,
      cabinPressurized: inputs.buildersGateCabinPressurized,
      gateProximity: inputs.buildersGateProximity,
      gatePan: inputs.buildersGatePan,
      railCharge: inputs.buildersGateRailCharge,
      orbitalHush: inputs.buildersGateOrbitalHush,
      gain: effectiveGain,
      reducedMotion: inputs.reducedMotion,
      monoAudio: mix.mono,
    });
  };

  const isBuildersGateSampleActive = (sample: BuildersGateSample): boolean =>
    sample.phase !== 'on-ring' ||
    sample.gateProximity > 0 ||
    sample.railCharge > 0 ||
    sample.orbitalHush > 0 ||
    inputs.craftMounted;

  const { idleStop, stop } = attachEngineIdleStop(inputs, state, emitStatus, (s) => {
    s.targets = null;
  });

  const syncBuildersGateParams = (prefs: AudioA11yPreferences = a11ySub.get()): void => {
    if (inputs.disposed) return;
    if (!state.handle) {
      if (inputs.unlocked) ensureBuildersGateStarted();
      return;
    }
    const sample = computeCurrentBuildersGateSample(prefs);
    try {
      state.targets = state.handle.setSample(sample);
    } catch {
      // Isolate worklet param port errors.
    }
    idleStop.syncActive(isBuildersGateSampleActive(sample));
  };

  const ensureBuildersGateStarted = (): void => {
    launchEngine(
      'buildersGate',
      opts.startBuildersGate,
      () => state.handle !== null,
      () => isBuildersGateSampleActive(computeCurrentBuildersGateSample()),
      (ctx, factory, isCustom) => {
        const dest = director.categoryInput('ambience') ?? director.masterOutput ?? null;
        const initialSample = computeCurrentBuildersGateSample();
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
                syncBuildersGateParams();
                emitStatus();
              }
            })
            .catch(() => {
              // Graceful fallback when AudioWorklet fails to load.
              if (!isCustom) failedEngines.add('buildersGate');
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
          if (!isCustom) failedEngines.add('buildersGate');
          state.handle = null;
          state.active = false;
          state.targets = null;
        }
      },
    );
  };

  const status = () =>
    formatAudioDirectorBuildersGateStatus(
      state.active && !inputs.disposed,
      computeCurrentBuildersGateSample(),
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
      syncBuildersGateParams();
    }
  };
  return {
    get handle() {
      return state.handle;
    },
    status,
    reset,
    stop,

    sync: syncBuildersGateParams,
    ensureStarted: ensureBuildersGateStarted,
  };
}

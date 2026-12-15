import type { AuroraChoirHandle, AuroraChoirSample, AuroraChoirTargets } from '@arcward/audio';
import type { AudioA11yPreferences } from '../../audio/a11y-bridge.ts';
import {
  AUDIO_DIRECTOR_AURORA_CHOIR_BASE_GAIN,
  AUDIO_DIRECTOR_AURORA_GLINT_COOLDOWN_MS,
  buildAuroraChoirSample,
  formatAudioDirectorAuroraChoirStatus,
} from '../model/aurora-choir.ts';
import { attachEngineIdleStop, type EngineContext, safeCall } from './context.ts';

export function createAuroraChoirEngine({
  app,
  opts,
  inputs,
  director,
  nowMs,
  a11ySub,
  failedEngines,
  launchEngine,
  emitStatus,
}: EngineContext) {
  const state: {
    handle: AuroraChoirHandle | null;
    active: boolean;
    targets: AuroraChoirTargets | null;
  } = { handle: null, active: false, targets: null };
  const computeCurrentAuroraChoirSample = (
    prefs: AudioA11yPreferences = a11ySub.get(),
  ): AuroraChoirSample => {
    const mix = director.getMixState();
    const effectiveGain = mix.muted
      ? 0
      : AUDIO_DIRECTOR_AURORA_CHOIR_BASE_GAIN * prefs.ambienceGain * mix.duckFactors.ambience;
    return buildAuroraChoirSample({
      spec: app.spec,
      pos: inputs.lastPos,
      daylight: inputs.daylight,
      eclipse: inputs.eclipse,
      altitudeM: inputs.lastHeightM,
      caveEnclosure: inputs.caveEnclosure,
      buildersGateProximity: Math.max(inputs.buildersGateProximity, inputs.auroraGateApproach01),
      buildersGatePhase: inputs.buildersGatePhase,
      gain: effectiveGain,
      reducedMotion: inputs.reducedMotion,
      monoAudio: mix.mono,
    });
  };

  const isAuroraChoirSampleActive = (sample: AuroraChoirSample): boolean =>
    sample.airDensity > 0 &&
    !sample.wrecked &&
    (sample.auroraIntensity > 0 || sample.eclipseDepth > 0);

    const { idleStop, stop } = attachEngineIdleStop(inputs, state, emitStatus, (s) => {
      s.targets = null;
    });
  const syncAuroraChoirParams = (prefs: AudioA11yPreferences = a11ySub.get()): void => {
    if (inputs.disposed) return;
    if (!state.handle) {
      if (inputs.unlocked) ensureAuroraChoirStarted();
      return;
    }
    const sample = computeCurrentAuroraChoirSample(prefs);
    const strength = Math.max(sample.auroraIntensity, sample.eclipseDepth);
    const prev = inputs.prevAuroraStrength;
    inputs.prevAuroraStrength = strength;
    try {
      state.targets = state.handle.setSample(sample);
    } catch {
      // Isolate worklet param port errors.
    }
    if (
      prev < 0.45 &&
      strength >= 0.55 &&
      !director.getMixState().muted &&
      !sample.wrecked &&
      sample.airDensity > 0
    ) {
      const now = nowMs();
      if (Number.isFinite(inputs.lastAuroraGlintMs) && now < inputs.lastAuroraGlintMs) {
        inputs.lastAuroraGlintMs = now - AUDIO_DIRECTOR_AURORA_GLINT_COOLDOWN_MS;
      }
      if (now - inputs.lastAuroraGlintMs >= AUDIO_DIRECTOR_AURORA_GLINT_COOLDOWN_MS) {
        inputs.lastAuroraGlintMs = now;
        try {
          state.handle.triggerCoronaGlint(inputs.reducedMotion ? 0.45 : 0.78, 0, 1);
        } catch {
          // Isolate glint port errors.
        }
      }
    }
    idleStop.syncActive(isAuroraChoirSampleActive(sample));
  };

  const ensureAuroraChoirStarted = (): void => {
    launchEngine(
      'auroraChoir',
      opts.startAuroraChoir,
      () => state.handle !== null,
      () => isAuroraChoirSampleActive(computeCurrentAuroraChoirSample()),
      (ctx, factory, isCustom) => {
        const dest = director.categoryInput('ambience') ?? director.masterOutput ?? null;
        const initialSample = computeCurrentAuroraChoirSample();
        try {
          const created = factory(ctx, dest, { initialSample });
          state.handle = created;
          state.active = true;
          state.targets = created.targets;
          inputs.prevAuroraStrength = Math.max(
            initialSample.auroraIntensity,
            initialSample.eclipseDepth,
          );
          void Promise.resolve(created.ready)
            .then(() => {
              if (inputs.disposed) {
                safeCall(() => created.stop());
                return;
              }
              if (state.handle === created) {
                state.active = true;
                syncAuroraChoirParams();
                emitStatus();
              }
            })
            .catch(() => {
              // Graceful fallback when AudioWorklet fails to load.
              if (!isCustom) failedEngines.add('auroraChoir');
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
          if (!isCustom) failedEngines.add('auroraChoir');
          state.handle = null;
          state.active = false;
          state.targets = null;
        }
      },
    );
  };

  const status = () =>
    formatAudioDirectorAuroraChoirStatus(
      state.active && !inputs.disposed,
      computeCurrentAuroraChoirSample(),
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
      syncAuroraChoirParams();
    }
  };
  return {
    get handle() {
      return state.handle;
    },
    status,
    reset,
    stop,
    sample: computeCurrentAuroraChoirSample,
    sync: syncAuroraChoirParams,
    ensureStarted: ensureAuroraChoirStarted,
  };
}

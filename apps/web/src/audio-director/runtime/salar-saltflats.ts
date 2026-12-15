import type {
  SalarSaltflatsHandle,
  SalarSaltflatsSample,
  SalarSaltflatsTargets,
} from '@arcward/audio';
import type { AudioA11yPreferences } from '../../audio/a11y-bridge.ts';
import {
  AUDIO_DIRECTOR_SALAR_CRACKLE_COOLDOWN_MS,
  AUDIO_DIRECTOR_SALAR_SALTFLATS_BASE_GAIN,
  buildSalarSaltflatsSample,
  formatAudioDirectorSalarSaltflatsStatus,
} from '../model/salar-saltflats.ts';
import { attachEngineIdleStop, type EngineContext, safeCall } from './context.ts';

export function createSalarSaltflatsEngine({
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
    handle: SalarSaltflatsHandle | null;
    active: boolean;
    targets: SalarSaltflatsTargets | null;
  } = { handle: null, active: false, targets: null };

  const computeCurrentSalarSaltflatsSample = (
    prefs: AudioA11yPreferences = a11ySub.get(),
  ): SalarSaltflatsSample => {
    const mix = director.getMixState();
    const effectiveGain = mix.muted
      ? 0
      : AUDIO_DIRECTOR_SALAR_SALTFLATS_BASE_GAIN * prefs.ambienceGain * mix.duckFactors.ambience;
    return buildSalarSaltflatsSample({
      spec: app.spec,
      pos: inputs.lastPos,
      groundH: inputs.lastGroundH,
      aglM: inputs.lastAglM,
      heightM: inputs.lastHeightM,
      daylight: inputs.daylight,
      windSpeedMps: inputs.stormWindMps,
      stormIntensity: inputs.stormIntensity,
      caveEnclosure: inputs.caveEnclosure,
      gain: effectiveGain,
      reducedMotion: inputs.reducedMotion,
      monoAudio: mix.mono,
    });
  };

  const isSalarSaltflatsSampleActive = (sample: SalarSaltflatsSample): boolean =>
    sample.salarPresence > 0 && sample.airDensity > 0 && !sample.wrecked && !sample.inOptionBWindow;

  const { idleStop, stop } = attachEngineIdleStop(inputs, state, emitStatus, (s) => {
    s.targets = null;
  });

  const syncSalarSaltflatsParams = (prefs: AudioA11yPreferences = a11ySub.get()): void => {
    if (inputs.disposed) return;
    if (!state.handle) {
      if (inputs.unlocked) ensureSalarSaltflatsStarted();
      return;
    }
    const sample = computeCurrentSalarSaltflatsSample(prefs);
    const prev = inputs.prevSalarPresence;
    inputs.prevSalarPresence = sample.salarPresence;
    try {
      state.targets = state.handle.setSample(sample);
    } catch {
      // Isolate worklet param port errors.
    }
    if (
      prev < 0.35 &&
      sample.salarPresence >= 0.55 &&
      !director.getMixState().muted &&
      isSalarSaltflatsSampleActive(sample)
    ) {
      const now = nowMs();
      if (Number.isFinite(inputs.lastSalarCrackleMs) && now < inputs.lastSalarCrackleMs) {
        inputs.lastSalarCrackleMs = now - AUDIO_DIRECTOR_SALAR_CRACKLE_COOLDOWN_MS;
      }
      if (now - inputs.lastSalarCrackleMs >= AUDIO_DIRECTOR_SALAR_CRACKLE_COOLDOWN_MS) {
        inputs.lastSalarCrackleMs = now;
        try {
          state.handle.triggerCrustCrackle(inputs.reducedMotion ? 0.45 : 0.72, 0, 1);
        } catch {
          // Isolate crackle port errors.
        }
      }
    }
    idleStop.syncActive(isSalarSaltflatsSampleActive(sample));
  };

  const ensureSalarSaltflatsStarted = (): void => {
    launchEngine(
      'salarSaltflats',
      opts.startSalarSaltflats,
      () => state.handle !== null,
      () => isSalarSaltflatsSampleActive(computeCurrentSalarSaltflatsSample()),
      (ctx, factory, isCustom) => {
        const dest = director.categoryInput('ambience') ?? director.masterOutput ?? null;
        const initialSample = computeCurrentSalarSaltflatsSample();
        try {
          const created = factory(ctx, dest, { initialSample });
          state.handle = created;
          state.active = true;
          state.targets = created.targets;
          inputs.prevSalarPresence = initialSample.salarPresence;
          void Promise.resolve(created.ready)
            .then(() => {
              if (inputs.disposed) {
                safeCall(() => created.stop());
                return;
              }
              if (state.handle === created) {
                state.active = true;
                syncSalarSaltflatsParams();
                emitStatus();
              }
            })
            .catch(() => {
              // Graceful fallback when AudioWorklet fails to load.
              if (!isCustom) failedEngines.add('salarSaltflats');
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
          if (!isCustom) failedEngines.add('salarSaltflats');
          state.handle = null;
          state.active = false;
          state.targets = null;
        }
      },
    );
  };

  const status = () =>
    formatAudioDirectorSalarSaltflatsStatus(
      state.active && !inputs.disposed,
      computeCurrentSalarSaltflatsSample(),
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
      syncSalarSaltflatsParams();
    }
  };

  return {
    get handle() {
      return state.handle;
    },
    status,
    reset,
    stop,
    sample: computeCurrentSalarSaltflatsSample,
    sync: syncSalarSaltflatsParams,
    ensureStarted: ensureSalarSaltflatsStarted,
  };
}

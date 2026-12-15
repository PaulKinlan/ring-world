import type {
  ObsidianSteppeHandle,
  ObsidianSteppeSample,
  ObsidianSteppeTargets,
} from '@arcward/audio';
import type { AudioA11yPreferences } from '../../audio/a11y-bridge.ts';
import {
  AUDIO_DIRECTOR_OBSIDIAN_SHARD_COOLDOWN_MS,
  AUDIO_DIRECTOR_OBSIDIAN_STEPPE_BASE_GAIN,
  buildObsidianSteppeSample,
  formatAudioDirectorObsidianSteppeStatus,
} from '../model/obsidian-steppe.ts';
import { attachEngineIdleStop, type EngineContext, safeCall } from './context.ts';

export function createObsidianSteppeEngine({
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
    handle: ObsidianSteppeHandle | null;
    active: boolean;
    targets: ObsidianSteppeTargets | null;
  } = { handle: null, active: false, targets: null };
  const computeCurrentObsidianSteppeSample = (
    prefs: AudioA11yPreferences = a11ySub.get(),
  ): ObsidianSteppeSample => {
    const mix = director.getMixState();
    const effectiveGain = mix.muted
      ? 0
      : AUDIO_DIRECTOR_OBSIDIAN_STEPPE_BASE_GAIN * prefs.ambienceGain * mix.duckFactors.ambience;
    return buildObsidianSteppeSample({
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

  const isObsidianSteppeSampleActive = (sample: ObsidianSteppeSample): boolean =>
    sample.steppePresence > 0 &&
    sample.airDensity > 0 &&
    !sample.wrecked &&
    !sample.inOptionBWindow;

  const { idleStop, stop } = attachEngineIdleStop(inputs, state, emitStatus, (s) => {
    s.targets = null;
  });

  const syncObsidianSteppeParams = (prefs: AudioA11yPreferences = a11ySub.get()): void => {
    if (inputs.disposed) return;
    if (!state.handle) {
      if (inputs.unlocked) ensureObsidianSteppeStarted();
      return;
    }
    const sample = computeCurrentObsidianSteppeSample(prefs);
    const prev = inputs.prevSteppePresence;
    inputs.prevSteppePresence = sample.steppePresence;
    try {
      state.targets = state.handle.setSample(sample);
    } catch {
      // Isolate worklet param port errors.
    }
    if (
      prev < 0.35 &&
      sample.steppePresence >= 0.55 &&
      !director.getMixState().muted &&
      !sample.wrecked &&
      !sample.inOptionBWindow &&
      sample.airDensity > 0
    ) {
      const now = nowMs();
      if (Number.isFinite(inputs.lastObsidianShardMs) && now < inputs.lastObsidianShardMs) {
        inputs.lastObsidianShardMs = now - AUDIO_DIRECTOR_OBSIDIAN_SHARD_COOLDOWN_MS;
      }
      if (now - inputs.lastObsidianShardMs >= AUDIO_DIRECTOR_OBSIDIAN_SHARD_COOLDOWN_MS) {
        inputs.lastObsidianShardMs = now;
        try {
          state.handle.triggerShardClink(inputs.reducedMotion ? 0.45 : 0.72, 0, 1);
        } catch {
          // Isolate shard-clink port errors.
        }
      }
    }
    idleStop.syncActive(isObsidianSteppeSampleActive(sample));
  };

  const ensureObsidianSteppeStarted = (): void => {
    launchEngine(
      'obsidianSteppe',
      opts.startObsidianSteppe,
      () => state.handle !== null,
      () => isObsidianSteppeSampleActive(computeCurrentObsidianSteppeSample()),
      (ctx, factory, isCustom) => {
        const dest = director.categoryInput('ambience') ?? director.masterOutput ?? null;
        const initialSample = computeCurrentObsidianSteppeSample();
        try {
          const created = factory(ctx, dest, { initialSample });
          state.handle = created;
          state.active = true;
          state.targets = created.targets;
          inputs.prevSteppePresence = initialSample.steppePresence;
          void Promise.resolve(created.ready)
            .then(() => {
              if (inputs.disposed) {
                safeCall(() => created.stop());
                return;
              }
              if (state.handle === created) {
                state.active = true;
                syncObsidianSteppeParams();
                emitStatus();
              }
            })
            .catch(() => {
              // Graceful fallback when AudioWorklet fails to load.
              if (!isCustom) failedEngines.add('obsidianSteppe');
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
          if (!isCustom) failedEngines.add('obsidianSteppe');
          state.handle = null;
          state.active = false;
          state.targets = null;
        }
      },
    );
  };

  const status = () =>
    formatAudioDirectorObsidianSteppeStatus(
      state.active && !inputs.disposed,
      computeCurrentObsidianSteppeSample(),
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
      syncObsidianSteppeParams();
    }
  };
  return {
    get handle() {
      return state.handle;
    },
    status,
    reset,
    stop,
    sample: computeCurrentObsidianSteppeSample,
    sync: syncObsidianSteppeParams,
    ensureStarted: ensureObsidianSteppeStarted,
  };
}

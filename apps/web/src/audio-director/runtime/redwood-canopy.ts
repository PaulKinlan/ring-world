import type {
  RedwoodCanopyHandle,
  RedwoodCanopySample,
  RedwoodCanopyTargets,
} from '@arcward/audio';
import type { AudioA11yPreferences } from '../../audio/a11y-bridge.ts';
import {
  AUDIO_DIRECTOR_REDWOOD_CANOPY_BASE_GAIN,
  AUDIO_DIRECTOR_REDWOOD_DRIP_COOLDOWN_MS,
  buildRedwoodCanopySample,
  formatAudioDirectorRedwoodCanopyStatus,
} from '../model/redwood-canopy.ts';
import { attachEngineIdleStop, type EngineContext, safeCall } from './context.ts';

export function createRedwoodCanopyEngine({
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
    handle: RedwoodCanopyHandle | null;
    active: boolean;
    targets: RedwoodCanopyTargets | null;
  } = { handle: null, active: false, targets: null };
  const computeCurrentRedwoodCanopySample = (
    prefs: AudioA11yPreferences = a11ySub.get(),
  ): RedwoodCanopySample => {
    const mix = director.getMixState();
    const effectiveGain = mix.muted
      ? 0
      : AUDIO_DIRECTOR_REDWOOD_CANOPY_BASE_GAIN * prefs.ambienceGain * mix.duckFactors.ambience;
    return buildRedwoodCanopySample({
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

  const isRedwoodCanopySampleActive = (sample: RedwoodCanopySample): boolean =>
    sample.canopyDensity > 0 && sample.airDensity > 0 && !sample.wrecked && !sample.inOptionBWindow;

  const { idleStop, stop } = attachEngineIdleStop(inputs, state, emitStatus, (s) => {
    s.targets = null;
  });

  const syncRedwoodCanopyParams = (prefs: AudioA11yPreferences = a11ySub.get()): void => {
    if (inputs.disposed) return;
    if (!state.handle) {
      if (inputs.unlocked) ensureRedwoodCanopyStarted();
      return;
    }
    const sample = computeCurrentRedwoodCanopySample(prefs);
    const prev = inputs.prevCanopyDensity;
    inputs.prevCanopyDensity = sample.canopyDensity;
    try {
      state.targets = state.handle.setSample(sample);
    } catch {
      // Isolate worklet param port errors.
    }
    if (
      prev < 0.35 &&
      sample.canopyDensity >= 0.55 &&
      !director.getMixState().muted &&
      !sample.wrecked &&
      !sample.inOptionBWindow &&
      sample.airDensity > 0
    ) {
      const now = nowMs();
      if (Number.isFinite(inputs.lastRedwoodDripMs) && now < inputs.lastRedwoodDripMs) {
        inputs.lastRedwoodDripMs = now - AUDIO_DIRECTOR_REDWOOD_DRIP_COOLDOWN_MS;
      }
      if (now - inputs.lastRedwoodDripMs >= AUDIO_DIRECTOR_REDWOOD_DRIP_COOLDOWN_MS) {
        inputs.lastRedwoodDripMs = now;
        try {
          state.handle.triggerNeedleDrip(inputs.reducedMotion ? 0.45 : 0.72, 0, 1);
        } catch {
          // Isolate drip port errors.
        }
      }
    }
    idleStop.syncActive(isRedwoodCanopySampleActive(sample));
  };

  const ensureRedwoodCanopyStarted = (): void => {
    launchEngine(
      'redwoodCanopy',
      opts.startRedwoodCanopy,
      () => state.handle !== null,
      () => isRedwoodCanopySampleActive(computeCurrentRedwoodCanopySample()),
      (ctx, factory, isCustom) => {
        const dest = director.categoryInput('ambience') ?? director.masterOutput ?? null;
        const initialSample = computeCurrentRedwoodCanopySample();
        try {
          const created = factory(ctx, dest, { initialSample });
          state.handle = created;
          state.active = true;
          state.targets = created.targets;
          inputs.prevCanopyDensity = initialSample.canopyDensity;
          void Promise.resolve(created.ready)
            .then(() => {
              if (inputs.disposed) {
                safeCall(() => created.stop());
                return;
              }
              if (state.handle === created) {
                state.active = true;
                syncRedwoodCanopyParams();
                emitStatus();
              }
            })
            .catch(() => {
              // Graceful fallback when AudioWorklet fails to load.
              if (!isCustom) failedEngines.add('redwoodCanopy');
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
          if (!isCustom) failedEngines.add('redwoodCanopy');
          state.handle = null;
          state.active = false;
          state.targets = null;
        }
      },
    );
  };

  const status = () =>
    formatAudioDirectorRedwoodCanopyStatus(
      state.active && !inputs.disposed,
      computeCurrentRedwoodCanopySample(),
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
      syncRedwoodCanopyParams();
    }
  };
  return {
    get handle() {
      return state.handle;
    },
    status,
    reset,
    stop,
    sample: computeCurrentRedwoodCanopySample,
    sync: syncRedwoodCanopyParams,
    ensureStarted: ensureRedwoodCanopyStarted,
  };
}

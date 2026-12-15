import type { TraversalAudioHandle, TraversalAudioParams } from '@arcward/audio';
import type { AudioA11yPreferences } from '../../audio/a11y-bridge.ts';
import { AUDIO_DIRECTOR_TRAVERSAL_BASE_GAIN } from '../model/traversal.ts';
import { attachEngineIdleStop, type EngineContext, safeCall } from './context.ts';

export function createTraversalEngine({
  app,
  opts,
  inputs,
  director,
  a11ySub,
  failedEngines,
  launchEngine,
  emitStatus,
}: EngineContext) {
  const state: { handle: TraversalAudioHandle | null; active: boolean } = {
    handle: null,
    active: false,
  };
  const { idleStop, stop } = attachEngineIdleStop(inputs, state, emitStatus);
  const readSpecAirDensity = (): number => {
    const raw = app.spec?.atmosphere?.density;
    return typeof raw === 'number' && Number.isFinite(raw) ? raw : 1;
  };
  const syncTraversalParams = (prefs: AudioA11yPreferences = a11ySub.get()): void => {
    if (inputs.disposed) return;
    if (!state.handle) {
      if (inputs.unlocked) ensureTraversalStarted();
      return;
    }
    const mix = director.getMixState();
    const effectiveGain = mix.muted
      ? 0
      : AUDIO_DIRECTOR_TRAVERSAL_BASE_GAIN * prefs.effectsGain * mix.duckFactors.footsteps;
    const airDensity = readSpecAirDensity();
    const totalSpeedMps =
      inputs.traversalMode === 'fly' ||
      inputs.traversalMode === 'glider' ||
      !inputs.traversalGrounded
        ? Math.hypot(inputs.traversalSpeedMps, inputs.traversalVerticalMps)
        : inputs.traversalSpeedMps;
    const patch: Partial<TraversalAudioParams> = {
      airDensity,
      mode: inputs.traversalMode,
      surface: inputs.traversalSurface,
      grounded: inputs.traversalGrounded,
      speedMps: totalSpeedMps,
      verticalSpeedMps: inputs.traversalVerticalMps,
      bankRad: inputs.traversalBankRad,
      gain: effectiveGain,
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

  const ensureTraversalStarted = (): void => {
    launchEngine(
      'traversal',
      opts.startTraversal,
      () => state.handle !== null,
      () => readSpecAirDensity() > 0.01,
      (ctx, factory, isCustom) => {
        const dest = director.categoryInput('footsteps') ?? director.masterOutput ?? null;
        const prefs = a11ySub.get();
        const mix = director.getMixState();
        const airDensity =
          typeof app.spec?.atmosphere?.density === 'number' &&
          Number.isFinite(app.spec.atmosphere.density)
            ? app.spec.atmosphere.density
            : 1;
        try {
          const created = factory(ctx, dest, {
            initialParams: {
              airDensity,
              mode: inputs.traversalMode,
              surface: inputs.traversalSurface,
              grounded: inputs.traversalGrounded,
              speedMps: inputs.traversalSpeedMps,
              verticalSpeedMps: inputs.traversalVerticalMps,
              bankRad: inputs.traversalBankRad,
              gain: mix.muted
                ? 0
                : AUDIO_DIRECTOR_TRAVERSAL_BASE_GAIN *
                  prefs.effectsGain *
                  mix.duckFactors.footsteps,
              reducedMotion: inputs.reducedMotion,
              mono: mix.mono,
            },
          });
          state.handle = created;
          state.active = true;
          void Promise.resolve(created.ready)
            .then(() => {
              if (inputs.disposed) {
                safeCall(() => created.stop());
                return;
              }
              if (state.handle === created) {
                state.active = true;
                syncTraversalParams();
                emitStatus();
              }
            })
            .catch(() => {
              // Graceful fallback when AudioWorklet fails to load.
              if (!isCustom) failedEngines.add('traversal');
              if (state.handle === created) {
                idleStop.cancel();
                state.handle = null;
                state.active = false;
                emitStatus();
              }
              safeCall(() => created.stop());
            });
        } catch {
          if (!isCustom) failedEngines.add('traversal');
          state.handle = null;
          state.active = false;
        }
      },
    );
  };

  const status = () => ({
    active: state.active && !inputs.disposed,
    mode: inputs.traversalMode,
    surface: inputs.traversalSurface,
    grounded: inputs.traversalGrounded,
    speedMps: inputs.traversalSpeedMps,
    verticalSpeedMps: inputs.traversalVerticalMps,
  });
  const reset = () => {
    if (state.handle) {
      try {
        state.handle.reset();
      } catch {
        // Isolate reset port errors.
      }
      syncTraversalParams();
    }
  };
  return {
    get handle() {
      return state.handle;
    },
    status,
    reset,
    stop,
    sync: syncTraversalParams,
    ensureStarted: ensureTraversalStarted,
  };
}

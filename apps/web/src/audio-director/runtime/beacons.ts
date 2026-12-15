import type { BeaconChimeParams, BeaconChimesHandle } from '@arcward/audio';
import type { AudioA11yPreferences } from '../../audio/a11y-bridge.ts';
import {
  AUDIO_DIRECTOR_BEACON_BASE_GAIN,
  buildBeaconChimeParams,
  resolveAudioDirectorBeaconStatus,
} from '../model/beacons.ts';
import { attachEngineIdleStop, type EngineContext, safeCall } from './context.ts';

export function createBeaconsEngine({
  app,
  opts,
  inputs,
  director,
  a11ySub,
  music,
  failedEngines,
  launchEngine,
  emitStatus,
}: EngineContext) {
  const state: {
    handle: BeaconChimesHandle | null;
    active: boolean;
    params: BeaconChimeParams | null;
  } = { handle: null, active: false, params: null };
  const computeCurrentBeaconParams = (
    prefs: AudioA11yPreferences = a11ySub.get(),
  ): BeaconChimeParams => {
    const mix = director.getMixState();
    const effectiveGain = mix.muted
      ? 0
      : AUDIO_DIRECTOR_BEACON_BASE_GAIN * prefs.uiGain * mix.duckFactors.ui;
    const candidates =
      typeof opts.resolveBeaconCandidates === 'function'
        ? opts.resolveBeaconCandidates(app.spec, inputs.lastPos)
        : undefined;
    return buildBeaconChimeParams({
      spec: app.spec,
      pos: inputs.lastPos,
      listenerYawRad: inputs.listenerYawRad,
      velS: inputs.listenerVelS,
      velU: inputs.listenerVelU,
      velH: inputs.listenerVelH,
      gain: effectiveGain,
      baseRootHz: music.profile.rootHz,
      reducedMotion: inputs.reducedMotion,
      monoAudio: mix.mono,
      candidates,
    });
  };

  const { idleStop, stop } = attachEngineIdleStop(inputs, state, emitStatus, (s) => {
    s.params = null;
  });
  const isBeaconParamsActive = (params: BeaconChimeParams): boolean =>
    params.airDensity > 0 && params.sources.length > 0;

  const syncBeaconParams = (prefs: AudioA11yPreferences = a11ySub.get()): void => {
    if (inputs.disposed) return;
    const params = computeCurrentBeaconParams(prefs);
    state.params = params;
    const active = isBeaconParamsActive(params);
    if (!state.handle) {
      if (inputs.unlocked && active) {
        ensureBeaconsStarted();
      }
      return;
    }
    try {
      state.handle.setParams(params);
    } catch {
      // Isolate worklet param port errors.
    }
    idleStop.syncActive(active);
  };

  const ensureBeaconsStarted = (): void => {
    launchEngine(
      'beacons',
      opts.startBeacons,
      () => state.handle !== null,
      () => {
        const params = computeCurrentBeaconParams();
        state.params = params;
        return isBeaconParamsActive(params);
      },
      (ctx, factory, isCustom) => {
        const dest = director.categoryInput('ui') ?? director.masterOutput ?? null;
        const initialParams = computeCurrentBeaconParams();
        state.params = initialParams;
        try {
          const created = factory(ctx, dest, { initialParams });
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
                syncBeaconParams();
                emitStatus();
              }
            })
            .catch(() => {
              // Graceful fallback when AudioWorklet fails to load.
              if (!isCustom) failedEngines.add('beacons');
              if (state.handle === created) {
                idleStop.cancel();
                state.handle = null;
                state.active = false;
                state.params = null;
                emitStatus();
              }
              safeCall(() => created.stop());
            });
        } catch {
          if (!isCustom) failedEngines.add('beacons');
          state.handle = null;
          state.active = false;
          state.params = null;
        }
      },
    );
  };

  const status = () =>
    resolveAudioDirectorBeaconStatus(
      state.active && !inputs.disposed,
      state.params ?? computeCurrentBeaconParams(),
    );
  const reset = () => {
    if (state.handle) {
      try {
        state.handle.reset();
      } catch {
        // Isolate reset port errors.
      }
      syncBeaconParams();
    }
  };
  const clearParams = () => {
    state.params = null;
  };
  return {
    get handle() {
      return state.handle;
    },
    status,
    reset,
    clearParams,
    stop,

    sync: syncBeaconParams,
    ensureStarted: ensureBeaconsStarted,
  };
}

import type {
  AmbientMusicController,
  AudioDirector,
  BuildersGatePhase,
  ExcavationStratum,
  HabitatAcousticProfile,
  PrecipitationKind,
  ShelterMaterialKind,
  TransitMaglevLineMode,
  TraversalMode,
  TraversalSurface,
} from '@arcward/audio';
import type { RingPos } from '@arcward/core';
import type { App } from '../../app.ts';
import type { AudioA11ySubscription } from '../../audio/a11y-bridge.ts';
import {
  type AudioDirectorEngineLoaders,
  DEFAULT_AUDIO_DIRECTOR_ENGINE_LOADERS,
} from '../engines/loaders.ts';
import type { AttachAudioDirectorOptions } from '../options.ts';
/** Per-attachment live inputs. Callbacks read these at use time, including after lazy loads. */
export interface EngineInputs {
  disposed: boolean;
  unlocked: boolean;
  windIntensity: number;
  stormIntensity: number;
  enclosure: number;
  caveEnclosure: number;
  caveDepthM: number;
  caveWetness: number;
  caveThemeOverride: unknown;
  caveKindOverride: unknown;
  caveFlooded: boolean;
  shelterEnclosure: number;
  shelterHearthLit: boolean;
  shelterHearthWarmth: number;
  shelterMaterial: ShelterMaterialKind;
  shelterBeaconLit: boolean;
  shelterPressurized: boolean;
  buildersGatePhase: BuildersGatePhase | null;
  craftMounted: boolean;
  craftRegime: string | null;
  craftSpeedMps: number;
  craftAirDensity: number | null;
  craftRcsAuthority: number;
  craftOrbitalHandoffReady: boolean;
  buildersGateCabinPressurized: boolean;
  buildersGateProximity: number;
  buildersGatePan: number;
  buildersGateRailCharge: number;
  buildersGateOrbitalHush: number;
  maglevLineMode: TransitMaglevLineMode;
  maglevSpeedMps: number;
  maglevBraking: number;
  maglevCabinPressurized: boolean;
  soaringThermalOverride: number | null;
  soaringCloudOverride: number | null;
  soaringBankOverride: number | null;
  excavationStratum: ExcavationStratum;
  excavationDigIntensity: number;
  excavationDepthM: number;
  daylight: number;
  eclipse: number;
  lastAglM: number;
  lastGroundH: number;
  lastHeightM: number;
  reducedMotion: boolean;
  habitatProfile: HabitatAcousticProfile;
  traversalMode: TraversalMode;
  traversalSurface: TraversalSurface;
  traversalGrounded: boolean;
  traversalSpeedMps: number;
  traversalVerticalMps: number;
  traversalBankRad: number;
  stormPrecipitation: PrecipitationKind;
  stormPrecipIntensity: number;
  stormWindMps: number;
  stormCellDistM: number;
  stormAirDensity: number;
  auroraGateApproach01: number;
  prevAuroraStrength: number;
  lastAuroraGlintMs: number;
  prevWetlandPresence: number;
  lastTidalBubbleMs: number;
  prevCanopyDensity: number;
  lastRedwoodDripMs: number;
  prevSteppePresence: number;
  lastObsidianShardMs: number;
  prevLagoonPresence: number;
  lastCoralShrimpMs: number;
  prevSalarPresence: number;
  lastSalarCrackleMs: number;
  listenerVelS: number;
  listenerVelU: number;
  listenerVelH: number;
  lastPos: RingPos | null;
  listenerYawRad: number;
}

/** Shared services only. Handles, active flags and cached targets belong to each engine. */
export interface EngineContext {
  readonly inputs: EngineInputs;
  readonly app: App;
  readonly director: AudioDirector;
  readonly opts: AttachAudioDirectorOptions;
  readonly music: AmbientMusicController;
  readonly nowMs: () => number;
  readonly a11ySub: Pick<AudioA11ySubscription, 'get'>;
  readonly emitStatus: () => void;
  readonly launchEngine: ReturnType<typeof createEngineLauncher>['launchEngine'];
  readonly failedEngines: Set<keyof AudioDirectorEngineLoaders>;
}

function hasAudioWorkletSupport(ctx: BaseAudioContext): boolean {
  return (
    Boolean(ctx.audioWorklet) &&
    typeof ctx.audioWorklet.addModule === 'function' &&
    typeof (globalThis as { AudioWorkletNode?: unknown }).AudioWorkletNode === 'function'
  );
}

export function safeCall(fn: (() => void) | undefined): void {
  if (typeof fn !== 'function') return;
  try {
    fn();
  } catch {
    // Isolate listener or teardown errors.
  }
}

/** Grace delay (ms) after an engine goes inactive so smooth worklet fade-out completes before teardown. */
export const AUDIO_DIRECTOR_IDLE_STOP_MS = 5_000;

export interface EngineIdleStopGuard {
  /** Tracks condition activity; cancels pending teardown when active, schedules stop after grace delay when inactive. */
  syncActive(active: boolean): void;
  /** Resets an already-armed countdown so a fresh transient trigger can finish ringing out. */
  defer(): void;
  /** Cancels any pending idle-stop timer immediately. */
  cancel(): void;
  /** True while an idle-stop countdown timer is armed. */
  isPending(): boolean;
}

export interface CreateEngineIdleStopGuardOptions {
  readonly isDisposed: () => boolean;
  readonly isRunning: () => boolean;
  readonly onIdleStop: () => void;
  readonly graceMs?: number;
}

/**
 * Shared grace-period teardown guard for `audio-director` AudioWorklet engines:
 * preserves click-free fade-out while inactive, cancels immediately on re-entry or full stop,
 * and avoids dangling timers via `.unref?.()`.
 */
export function createEngineIdleStopGuard(
  opts: CreateEngineIdleStopGuardOptions,
): EngineIdleStopGuard {
  const graceMs =
    typeof opts.graceMs === 'number' && Number.isFinite(opts.graceMs) && opts.graceMs >= 0
      ? opts.graceMs
      : AUDIO_DIRECTOR_IDLE_STOP_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const cancel = (): void => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  };

  const arm = (): void => {
    if (timer !== undefined || opts.isDisposed() || !opts.isRunning()) return;
    timer = setTimeout(() => {
      timer = undefined;
      if (opts.isDisposed() || !opts.isRunning()) return;
      opts.onIdleStop();
    }, graceMs);
    (timer as { unref?: () => void }).unref?.();
  };

  return {
    syncActive(active: boolean): void {
      if (opts.isDisposed() || !opts.isRunning()) {
        cancel();
        return;
      }
      if (active) {
        cancel();
        return;
      }
      arm();
    },
    defer(): void {
      if (timer === undefined) return;
      cancel();
      arm();
    },
    cancel,
    isPending: () => timer !== undefined,
  };
}

export interface ManagedEngineState {
  handle: { stop(): void } | null;
  active: boolean;
}

/** Stops an active worklet handle cleanly and cancels any armed idle-stop timer. */
export function stopEngineState<TState extends ManagedEngineState>(
  state: TState,
  idleStop: EngineIdleStopGuard,
  onClear?: (state: TState) => void,
): void {
  idleStop.cancel();
  if (!state.handle) return;
  const toStop = state.handle;
  state.handle = null;
  state.active = false;
  onClear?.(state);
  safeCall(() => toStop.stop());
}

/** Wires a shared `EngineIdleStopGuard` and idempotent `stop()` callback for one runtime engine. */
export function attachEngineIdleStop<TState extends ManagedEngineState>(
  inputs: Pick<EngineInputs, 'disposed'>,
  state: TState,
  emitStatus: () => void,
  onClear?: (state: TState) => void,
  graceMs?: number,
): { readonly idleStop: EngineIdleStopGuard; readonly stop: () => void } {
  const stop = (): void => {
    stopEngineState(state, idleStop, onClear);
  };
  const idleStop = createEngineIdleStopGuard({
    isDisposed: () => inputs.disposed,
    isRunning: () => state.handle !== null,
    onIdleStop: () => {
      stop();
      emitStatus();
    },
    graceMs,
  });
  return { idleStop, stop };
}

export function createEngineLauncher(
  opts: AttachAudioDirectorOptions,
  director: AudioDirector,
  inputs: EngineInputs,
) {
  const engineLoaders: AudioDirectorEngineLoaders = opts.engineLoaders
    ? { ...DEFAULT_AUDIO_DIRECTOR_ENGINE_LOADERS, ...opts.engineLoaders }
    : DEFAULT_AUDIO_DIRECTOR_ENGINE_LOADERS;
  const loadingEngines = new Set<keyof AudioDirectorEngineLoaders>();
  const failedEngines = new Set<keyof AudioDirectorEngineLoaders>();

  const launchEngine = <K extends keyof AudioDirectorEngineLoaders>(
    key: K,
    customFactory: Awaited<ReturnType<AudioDirectorEngineLoaders[K]>> | null | undefined,
    isAlreadyStarted: () => boolean,
    shouldActivate: (() => boolean) | null,
    mount: (
      ctx: BaseAudioContext,
      factory: Awaited<ReturnType<AudioDirectorEngineLoaders[K]>>,
      isCustom: boolean,
    ) => void,
  ): void => {
    if (inputs.disposed || isAlreadyStarted() || customFactory === null) return;
    const ctx = director.context;
    if (!ctx) return;
    if (typeof customFactory === 'function') {
      mount(ctx, customFactory, true);
      return;
    }
    if (!hasAudioWorkletSupport(ctx)) return;
    if (loadingEngines.has(key) || failedEngines.has(key)) return;
    if (shouldActivate && !shouldActivate()) return;
    loadingEngines.add(key);
    const load = engineLoaders[key] as () => Promise<
      Awaited<ReturnType<AudioDirectorEngineLoaders[K]>>
    >;
    let pending: Promise<Awaited<ReturnType<AudioDirectorEngineLoaders[K]>>>;
    try {
      pending = Promise.resolve(load());
    } catch {
      loadingEngines.delete(key);
      failedEngines.add(key);
      return;
    }
    void pending
      .then((factory) => {
        loadingEngines.delete(key);
        if (inputs.disposed || isAlreadyStarted() || director.context !== ctx) return;
        mount(ctx, factory, false);
      })
      .catch(() => {
        loadingEngines.delete(key);
        failedEngines.add(key);
      });
  };

  return { launchEngine, loadingEngines, failedEngines };
}

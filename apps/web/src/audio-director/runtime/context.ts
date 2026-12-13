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
import type { AttachAudioDirectorOptions } from '../boot.ts';
import {
  type AudioDirectorEngineLoaders,
  DEFAULT_AUDIO_DIRECTOR_ENGINE_LOADERS,
} from '../engines/loaders.ts';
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

import type {
  AlpineGlacierHandle,
  AmbientMusicController,
  AudioDirector,
  AuroraChoirHandle,
  BeaconChimesHandle,
  BiomeAmbienceHandle,
  BuildersGateHandle,
  CaveDripHandle,
  CoralLagoonHandle,
  CylinderResonanceHandle,
  DesertCanyonHandle,
  ExcavationBedHandle,
  HabitatAcousticsHandle,
  MusicCaptionEvent,
  ObsidianSteppeHandle,
  RedwoodCanopyHandle,
  SalarSaltflatsHandle,
  ShelterHearthHandle,
  SoaringWindHandle,
  StartAlpineGlacierOptions,
  StartAuroraChoirOptions,
  StartBeaconChimesOptions,
  StartBiomeAmbienceOptions,
  StartBuildersGateOptions,
  StartCaveDripOptions,
  StartCoralLagoonOptions,
  StartCylinderResonanceOptions,
  StartDesertCanyonOptions,
  StartExcavationBedOptions,
  StartHabitatAcousticsOptions,
  StartObsidianSteppeOptions,
  StartRedwoodCanopyOptions,
  StartSalarSaltflatsOptions,
  StartShelterHearthOptions,
  StartSoaringWindOptions,
  StartStormFrontAudioOptions,
  StartTidalEstuaryOptions,
  StartTransitMaglevOptions,
  StartTraversalAudioOptions,
  StartVolcanicGeothermalOptions,
  StartWaterAcousticsOptions,
  StormFrontAudioHandle,
  TidalEstuaryHandle,
  TransitMaglevHandle,
  TraversalAudioHandle,
  VolcanicGeothermalHandle,
  WaterAcousticsHandle,
} from '@arcward/audio';
import type { LightSample, RingPos, RingSpec } from '@arcward/core';
import type { RingContext } from '@arcward/worldgen';
import type { AudioDirectorEngineLoaders } from './engines/loaders.ts';
import type { BeaconLandmarkCandidate } from './types.ts';

/** Coordinated `-40%` cross-duck scale applied to `audio-director` ambient beds when `audio-soundscape` is active (#6305). */
export const AUDIO_DIRECTOR_WITH_SOUNDSCAPE_DUCK = 0.6;

export interface LightModuleLike {
  readonly createLightSample: () => LightSample;
  readonly lightAtInto: (
    spec: RingSpec,
    sM: number,
    uM: number,
    timeS: number,
    out: LightSample,
    repairedMask?: number,
  ) => unknown;
}

export interface WorldgenHeightLike {
  readonly ringContext: (spec: RingSpec) => RingContext;
  readonly heightAt: (ctx: RingContext, ts0: number, s: number, u: number) => number;
}

export interface AttachAudioDirectorOptions {
  /** Override the shared `AudioDirector` (useful in deterministic tests). */
  readonly director?: AudioDirector;
  /** Override the ambient music controller factory (useful in deterministic tests). */
  readonly createMusic?: (
    ctx: BaseAudioContext | null,
    onCaption: (ev: MusicCaptionEvent) => void,
    initialSpec: RingSpec | undefined,
  ) => AmbientMusicController;
  /** Override `window` target (defaults to `globalThis.window`). */
  readonly win?: (Window & Record<string, unknown>) | null;
  /** Override `document` target (defaults to `globalThis.document`). */
  readonly doc?: Document | null;
  /** Override `localStorage` for `a11y-settings` hydration. */
  readonly storage?: Pick<Storage, 'getItem'> | null;
  /** Override monotonic clock in milliseconds (defaults to `performance.now`). */
  readonly nowMs?: () => number;
  /** Override light poll cadence in milliseconds (defaults to `500 ms`; `0` disables interval). */
  readonly pollMs?: number;
  /** Optional injected `@arcward/light` module (defaults to lazy dynamic import). */
  readonly lightMod?: LightModuleLike | null;
  /** Optional injected `@arcward/worldgen` module (defaults to lazy dynamic import). */
  readonly worldgenMod?: WorldgenHeightLike | null;
  /** Optional injected `startHabitatAcoustics` factory (defaults to `@arcward/audio` `startHabitatAcoustics`). */
  readonly startHabitat?:
    | ((
        ctx: BaseAudioContext,
        destination: AudioNode | null,
        options: StartHabitatAcousticsOptions,
      ) => HabitatAcousticsHandle)
    | null;
  /** Optional injected `startTraversalAudio` factory (defaults to `@arcward/audio` `startTraversalAudio`). */
  readonly startTraversal?:
    | ((
        ctx: BaseAudioContext,
        destination: AudioNode | null,
        options: StartTraversalAudioOptions,
      ) => TraversalAudioHandle)
    | null;
  /** Optional injected `startStormFrontAudio` factory (defaults to `@arcward/audio` `startStormFrontAudio`). */
  readonly startStorm?:
    | ((
        ctx: BaseAudioContext,
        destination: AudioNode | null,
        options: StartStormFrontAudioOptions,
      ) => StormFrontAudioHandle)
    | null;
  /** Optional injected `startBiomeAmbience` factory (defaults to `@arcward/audio` `startBiomeAmbience`). */
  readonly startBiome?:
    | ((
        ctx: BaseAudioContext,
        destination: AudioNode | null,
        options: StartBiomeAmbienceOptions,
      ) => BiomeAmbienceHandle)
    | null;
  /** Optional injected `startBeaconChimes` factory (defaults to `@arcward/audio` `startBeaconChimes`). */
  readonly startBeacons?:
    | ((
        ctx: BaseAudioContext,
        destination: AudioNode | null,
        options: StartBeaconChimesOptions,
      ) => BeaconChimesHandle)
    | null;
  /** Optional custom landmark/cairn/portal candidate resolver for `beacon-chimes`. */
  readonly resolveBeaconCandidates?: (
    spec: RingSpec | null | undefined,
    pos: RingPos | null | undefined,
  ) => readonly BeaconLandmarkCandidate[];
  /** Optional injected `startWaterAcoustics` factory (defaults to `@arcward/audio` `startWaterAcoustics`). */
  readonly startWater?:
    | ((
        ctx: BaseAudioContext,
        destination: AudioNode | null,
        options: StartWaterAcousticsOptions,
      ) => WaterAcousticsHandle)
    | null;
  /** Optional injected `startCylinderResonance` factory (defaults to `@arcward/audio` `startCylinderResonance`). */
  readonly startCylinder?:
    | ((
        ctx: BaseAudioContext,
        destination: AudioNode | null,
        options: StartCylinderResonanceOptions,
      ) => CylinderResonanceHandle)
    | null;
  /** Optional injected `startVolcanicGeothermal` factory (defaults to `@arcward/audio` `startVolcanicGeothermal`). */
  readonly startVolcanic?:
    | ((
        ctx: BaseAudioContext,
        destination: AudioNode | null,
        options: StartVolcanicGeothermalOptions,
      ) => VolcanicGeothermalHandle)
    | null;
  /** Optional injected `startAlpineGlacier` factory (defaults to `@arcward/audio` `startAlpineGlacier`). */
  readonly startGlacier?:
    | ((
        ctx: BaseAudioContext,
        destination: AudioNode | null,
        options: StartAlpineGlacierOptions,
      ) => AlpineGlacierHandle)
    | null;
  /** Optional injected `startDesertCanyon` factory (defaults to `@arcward/audio` `startDesertCanyon`). */
  readonly startDesert?:
    | ((
        ctx: BaseAudioContext,
        destination: AudioNode | null,
        options: StartDesertCanyonOptions,
      ) => DesertCanyonHandle)
    | null;
  /** Optional injected `startShelterHearth` factory (defaults to `@arcward/audio` `startShelterHearth`). */
  readonly startShelter?:
    | ((
        ctx: BaseAudioContext,
        destination: AudioNode | null,
        options: StartShelterHearthOptions,
      ) => ShelterHearthHandle)
    | null;
  /** Optional injected `startBuildersGate` factory (defaults to `@arcward/audio` `startBuildersGate`). */
  readonly startBuildersGate?:
    | ((
        ctx: BaseAudioContext,
        destination: AudioNode | null,
        options: StartBuildersGateOptions,
      ) => BuildersGateHandle)
    | null;
  /** Optional injected `startTransitMaglev` factory (defaults to `@arcward/audio` `startTransitMaglev`). */
  readonly startMaglev?:
    | ((
        ctx: BaseAudioContext,
        destination: AudioNode | null,
        options: StartTransitMaglevOptions,
      ) => TransitMaglevHandle)
    | null;
  /** Optional injected `startSoaringWind` factory (defaults to `@arcward/audio` `startSoaringWind`). */
  readonly startSoaringWind?:
    | ((
        ctx: BaseAudioContext,
        destination: AudioNode | null,
        options: StartSoaringWindOptions,
      ) => SoaringWindHandle)
    | null;
  /** Optional injected `startExcavationBed` factory (defaults to `@arcward/audio` `startExcavationBed`). */
  readonly startExcavation?:
    | ((
        ctx: BaseAudioContext,
        destination: AudioNode | null,
        options: StartExcavationBedOptions,
      ) => ExcavationBedHandle)
    | null;
  /** Optional injected `startCaveDrip` factory (defaults to `@arcward/audio` `startCaveDrip`). */
  readonly startCaveDrip?:
    | ((
        ctx: BaseAudioContext,
        destination: AudioNode | null,
        options: StartCaveDripOptions,
      ) => CaveDripHandle)
    | null;
  /** Optional injected `startAuroraChoir` factory (defaults to `@arcward/audio` `startAuroraChoir`). */
  readonly startAuroraChoir?:
    | ((
        ctx: BaseAudioContext,
        destination: AudioNode | null,
        options: StartAuroraChoirOptions,
      ) => AuroraChoirHandle)
    | null;
  /** Optional injected `startTidalEstuary` factory (defaults to `@arcward/audio` `startTidalEstuary`). */
  readonly startTidalEstuary?:
    | ((
        ctx: BaseAudioContext,
        destination: AudioNode | null,
        options: StartTidalEstuaryOptions,
      ) => TidalEstuaryHandle)
    | null;
  /** Optional injected `startRedwoodCanopy` factory (defaults to `@arcward/audio` `startRedwoodCanopy`). */
  readonly startRedwoodCanopy?:
    | ((
        ctx: BaseAudioContext,
        destination: AudioNode | null,
        options: StartRedwoodCanopyOptions,
      ) => RedwoodCanopyHandle)
    | null;
  /** Optional injected `startObsidianSteppe` factory (defaults to `@arcward/audio` `startObsidianSteppe`). */
  readonly startObsidianSteppe?:
    | ((
        ctx: BaseAudioContext,
        destination: AudioNode | null,
        options: StartObsidianSteppeOptions,
      ) => ObsidianSteppeHandle)
    | null;
  /** Optional injected `startCoralLagoon` factory (defaults to `@arcward/audio` `startCoralLagoon`). */
  readonly startCoralLagoon?:
    | ((
        ctx: BaseAudioContext,
        destination: AudioNode | null,
        options: StartCoralLagoonOptions,
      ) => CoralLagoonHandle)
    | null;
  /** Optional injected `startSalarSaltflats` factory (defaults to `@arcward/audio` `startSalarSaltflats`). */
  readonly startSalarSaltflats?:
    | ((
        ctx: BaseAudioContext,
        destination: AudioNode | null,
        options: StartSalarSaltflatsOptions,
      ) => SalarSaltflatsHandle)
    | null;
  /** Optional overrides for lazy per-engine dynamic module loaders (useful in deterministic tests). */
  readonly engineLoaders?: Partial<AudioDirectorEngineLoaders>;
  /** If true, also calls `director.dispose()` on `stop()` (default `false` for shared singleton). */
  readonly disposeDirectorOnStop?: boolean;
  /** Trigger `unlock()` immediately if a user gesture already happened while lazy-loading. */
  readonly initialGestureUnlocked?: boolean;
}

// Lazy per-engine module loaders for `apps/web/src/audio-director/boot.ts` (#4765).
// Each loader dynamically imports a narrow 1-line re-export shim so Vite/Rolldown splits each
// engine's `start.ts` + AudioWorklet asset out of the initial audio-director chunk and fetches
// situational/biome engines only when active.
import type {
  AlpineGlacierHandle,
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

export type AudioEngineFactory<TOpts, THandle> = (
  ctx: BaseAudioContext,
  destination: AudioNode | null,
  options: TOpts,
) => THandle;

export interface AudioDirectorEngineLoaders {
  readonly habitat: () => Promise<
    AudioEngineFactory<StartHabitatAcousticsOptions, HabitatAcousticsHandle>
  >;
  readonly traversal: () => Promise<
    AudioEngineFactory<StartTraversalAudioOptions, TraversalAudioHandle>
  >;
  readonly storm: () => Promise<
    AudioEngineFactory<StartStormFrontAudioOptions, StormFrontAudioHandle>
  >;
  readonly biome: () => Promise<AudioEngineFactory<StartBiomeAmbienceOptions, BiomeAmbienceHandle>>;
  readonly beacons: () => Promise<AudioEngineFactory<StartBeaconChimesOptions, BeaconChimesHandle>>;
  readonly water: () => Promise<
    AudioEngineFactory<StartWaterAcousticsOptions, WaterAcousticsHandle>
  >;
  readonly cylinder: () => Promise<
    AudioEngineFactory<StartCylinderResonanceOptions, CylinderResonanceHandle>
  >;
  readonly volcanic: () => Promise<
    AudioEngineFactory<StartVolcanicGeothermalOptions, VolcanicGeothermalHandle>
  >;
  readonly glacier: () => Promise<
    AudioEngineFactory<StartAlpineGlacierOptions, AlpineGlacierHandle>
  >;
  readonly desert: () => Promise<AudioEngineFactory<StartDesertCanyonOptions, DesertCanyonHandle>>;
  readonly shelter: () => Promise<
    AudioEngineFactory<StartShelterHearthOptions, ShelterHearthHandle>
  >;
  readonly buildersGate: () => Promise<
    AudioEngineFactory<StartBuildersGateOptions, BuildersGateHandle>
  >;
  readonly maglev: () => Promise<
    AudioEngineFactory<StartTransitMaglevOptions, TransitMaglevHandle>
  >;
  readonly soaringWind: () => Promise<
    AudioEngineFactory<StartSoaringWindOptions, SoaringWindHandle>
  >;
  readonly excavation: () => Promise<
    AudioEngineFactory<StartExcavationBedOptions, ExcavationBedHandle>
  >;
  readonly caveDrip: () => Promise<AudioEngineFactory<StartCaveDripOptions, CaveDripHandle>>;
  readonly auroraChoir: () => Promise<
    AudioEngineFactory<StartAuroraChoirOptions, AuroraChoirHandle>
  >;
  readonly tidalEstuary: () => Promise<
    AudioEngineFactory<StartTidalEstuaryOptions, TidalEstuaryHandle>
  >;
  readonly redwoodCanopy: () => Promise<
    AudioEngineFactory<StartRedwoodCanopyOptions, RedwoodCanopyHandle>
  >;
  readonly obsidianSteppe: () => Promise<
    AudioEngineFactory<StartObsidianSteppeOptions, ObsidianSteppeHandle>
  >;
  readonly coralLagoon: () => Promise<
    AudioEngineFactory<StartCoralLagoonOptions, CoralLagoonHandle>
  >;
  readonly salarSaltflats: () => Promise<
    AudioEngineFactory<StartSalarSaltflatsOptions, SalarSaltflatsHandle>
  >;
}

export const DEFAULT_AUDIO_DIRECTOR_ENGINE_LOADERS: AudioDirectorEngineLoaders = {
  habitat: () => import('./habitat.ts').then((m) => m.startHabitatAcoustics),
  traversal: () => import('./traversal.ts').then((m) => m.startTraversalAudio),
  storm: () => import('./storm.ts').then((m) => m.startStormFrontAudio),
  biome: () => import('./biome.ts').then((m) => m.startBiomeAmbience),
  beacons: () => import('./beacons.ts').then((m) => m.startBeaconChimes),
  water: () => import('./water.ts').then((m) => m.startWaterAcoustics),
  cylinder: () => import('./cylinder.ts').then((m) => m.startCylinderResonance),
  volcanic: () => import('./volcanic.ts').then((m) => m.startVolcanicGeothermal),
  glacier: () => import('./glacier.ts').then((m) => m.startAlpineGlacier),
  desert: () => import('./desert.ts').then((m) => m.startDesertCanyon),
  shelter: () => import('./shelter.ts').then((m) => m.startShelterHearth),
  buildersGate: () => import('./builders-gate.ts').then((m) => m.startBuildersGate),
  maglev: () => import('./maglev.ts').then((m) => m.startTransitMaglev),
  soaringWind: () => import('./soaring-wind.ts').then((m) => m.startSoaringWind),
  excavation: () => import('./excavation.ts').then((m) => m.startExcavationBed),
  caveDrip: () => import('./cave-drip.ts').then((m) => m.startCaveDrip),
  auroraChoir: () => import('./aurora-choir.ts').then((m) => m.startAuroraChoir),
  tidalEstuary: () => import('./tidal-estuary.ts').then((m) => m.startTidalEstuary),
  redwoodCanopy: () => import('./redwood-canopy.ts').then((m) => m.startRedwoodCanopy),
  obsidianSteppe: () => import('./obsidian-steppe.ts').then((m) => m.startObsidianSteppe),
  coralLagoon: () => import('./coral-lagoon.ts').then((m) => m.startCoralLagoon),
  salarSaltflats: () => import('./salar-saltflats.ts').then((m) => m.startSalarSaltflats),
};

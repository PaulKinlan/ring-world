import type {
  AlpineGlacierHandle,
  AmbientMusicController,
  AudioDirector,
  AudioMixState,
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
  MusicBloomKind,
  ObsidianSteppeHandle,
  RedwoodCanopyHandle,
  RingMusicProfile,
  SalarSaltflatsHandle,
  ShelterHearthHandle,
  SoaringWindHandle,
  StormFrontAudioHandle,
  TidalEstuaryHandle,
  TransitMaglevHandle,
  TraversalAudioHandle,
  VolcanicGeothermalHandle,
  WaterAcousticsHandle,
} from '@arcward/audio';
import type { AudioDirectorAuroraChoirStatus } from './aurora-choir.ts';
import type { AudioDirectorBeaconStatus } from './beacons.ts';
import type { AudioDirectorBiomeStatus } from './biome.ts';
import type { AudioDirectorBuildersGateStatus } from './builders-gate.ts';
import type { AudioDirectorCaveDripStatus } from './cave-drip.ts';
import type { AudioDirectorCoralLagoonStatus } from './coral-lagoon.ts';
import type { AudioDirectorCylinderStatus } from './cylinder.ts';
import type { AudioDirectorDesertStatus } from './desert.ts';
import type { AudioDirectorExcavationStatus } from './excavation.ts';
import type { AudioDirectorGlacierStatus } from './glacier.ts';
import type { AudioDirectorHabitatStatus } from './habitat.ts';
import type { AudioDirectorMaglevStatus } from './maglev.ts';
import type { AudioDirectorObsidianSteppeStatus } from './obsidian-steppe.ts';
import type { AudioDirectorRedwoodCanopyStatus } from './redwood-canopy.ts';
import type { AudioDirectorSalarSaltflatsStatus } from './salar-saltflats.ts';
import type { AudioDirectorShelterStatus } from './shelter.ts';
import type { AudioDirectorSoaringWindStatus } from './soaring-wind.ts';
import type { AudioDirectorStormStatus } from './storm.ts';
import type { AudioDirectorTidalEstuaryStatus } from './tidal-estuary.ts';
import type { AudioDirectorTraversalStatus } from './traversal.ts';
import type { AudioDirectorVolcanicStatus } from './volcanic.ts';
import type { AudioDirectorWaterStatus } from './water.ts';

/** Read-only status snapshot exposed on `AudioDirectorController.getStatus()` and status events. */
export interface AudioDirectorStatus {
  readonly active: boolean;
  readonly unlocked: boolean;
  readonly muted: boolean;
  readonly mono: boolean;
  readonly mix: AudioMixState;
  readonly musicProfile: RingMusicProfile;
  readonly lastBloom: MusicBloomKind | null;
  readonly windIntensity: number;
  readonly enclosure: number;
  readonly daylight: number;
  readonly eclipse: number;
  readonly habitat: AudioDirectorHabitatStatus;
  readonly traversal: AudioDirectorTraversalStatus;
  readonly storm: AudioDirectorStormStatus;
  readonly biome: AudioDirectorBiomeStatus;
  readonly beacons: AudioDirectorBeaconStatus;
  readonly water: AudioDirectorWaterStatus;
  readonly cylinder: AudioDirectorCylinderStatus;
  readonly volcanic: AudioDirectorVolcanicStatus;
  readonly glacier: AudioDirectorGlacierStatus;
  readonly desert: AudioDirectorDesertStatus;
  readonly shelter: AudioDirectorShelterStatus;
  readonly buildersGate: AudioDirectorBuildersGateStatus;
  readonly maglev: AudioDirectorMaglevStatus;
  readonly soaringWind: AudioDirectorSoaringWindStatus;
  readonly excavation: AudioDirectorExcavationStatus;
  readonly caveDrip: AudioDirectorCaveDripStatus;
  readonly auroraChoir: AudioDirectorAuroraChoirStatus;
  readonly tidalEstuary: AudioDirectorTidalEstuaryStatus;
  readonly redwoodCanopy: AudioDirectorRedwoodCanopyStatus;
  readonly obsidianSteppe: AudioDirectorObsidianSteppeStatus;
  readonly coralLagoon: AudioDirectorCoralLagoonStatus;
  readonly salarSaltflats: AudioDirectorSalarSaltflatsStatus;
}

/** Public handle returned by `attachAudioDirector()` and registered on `window.__arcwardAudioDirector`. */
export interface AudioDirectorController {
  readonly director: AudioDirector;
  readonly music: AmbientMusicController;
  readonly habitat: HabitatAcousticsHandle | null;
  readonly traversal: TraversalAudioHandle | null;
  readonly storm: StormFrontAudioHandle | null;
  readonly biome: BiomeAmbienceHandle | null;
  readonly beacons: BeaconChimesHandle | null;
  readonly water: WaterAcousticsHandle | null;
  readonly cylinder: CylinderResonanceHandle | null;
  readonly volcanic: VolcanicGeothermalHandle | null;
  readonly glacier: AlpineGlacierHandle | null;
  readonly desert: DesertCanyonHandle | null;
  readonly shelter: ShelterHearthHandle | null;
  readonly buildersGate: BuildersGateHandle | null;
  readonly maglev: TransitMaglevHandle | null;
  readonly soaringWind: SoaringWindHandle | null;
  readonly excavation: ExcavationBedHandle | null;
  readonly caveDrip: CaveDripHandle | null;
  readonly auroraChoir: AuroraChoirHandle | null;
  readonly tidalEstuary: TidalEstuaryHandle | null;
  readonly redwoodCanopy: RedwoodCanopyHandle | null;
  readonly obsidianSteppe: ObsidianSteppeHandle | null;
  readonly coralLagoon: CoralLagoonHandle | null;
  readonly salarSaltflats: SalarSaltflatsHandle | null;
  readonly muted: boolean;
  readonly unlocked: boolean;
  getStatus(): AudioDirectorStatus;
  setMuted(muted: boolean): void;
  toggleMute(): boolean;
  triggerBloom(kind: MusicBloomKind): boolean;
  sampleNow(): void;
  unlock(): void;
  stop(): void;
}

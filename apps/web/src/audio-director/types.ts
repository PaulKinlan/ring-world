// Pure types, constants, and deterministic helpers for `?flags=audio-director`
// (`apps/web/src/audio-director/`, Concept Sweep Lens 3 #1c).
import {
  type AcousticCue,
  type AlpineGlacierBiomeMode,
  type AlpineGlacierHandle,
  type AlpineGlacierSample,
  type AlpineGlacierTargets,
  type AmbientMusicController,
  type AudioDirector,
  type AudioMixState,
  type AuroraChoirHandle,
  type AuroraChoirMode,
  type AuroraChoirSample,
  type AuroraChoirTargets,
  type BeaconChimeCategory,
  type BeaconChimeParams,
  type BeaconChimeSourceInput,
  type BeaconChimesHandle,
  type BiomeAmbienceHandle,
  type BiomeAmbienceSample,
  type BiomeAmbienceTargets,
  type BuildersGateHandle,
  type BuildersGatePhase,
  type BuildersGateSample,
  type BuildersGateTargets,
  type CaveAcousticTheme,
  type CaveDripHandle,
  type CaveDripSample,
  type CaveDripTargets,
  type CoralLagoonHandle,
  type CoralLagoonMode,
  type CoralLagoonSample,
  type CoralLagoonTargets,
  type CylinderResonanceHandle,
  type CylinderResonanceSample,
  type CylinderResonanceTargets,
  computeAlpineGlacierTargets,
  computeAuroraChoirTargets,
  computeBiomeAmbienceTargets,
  computeBuildersGateTargets,
  computeCaveDripTargets,
  computeCoralLagoonTargets,
  computeCylinderResonanceTargets,
  computeDesertCanyonTargets,
  computeExcavationBedTargets,
  computeObsidianSteppeTargets,
  computeRedwoodCanopyTargets,
  computeShelterHearthTargets,
  computeSoaringWindTargets,
  computeTidalEstuaryTargets,
  computeTransitMaglevTargets,
  computeVolcanicGeothermalTargets,
  computeWaterAcousticsTargets,
  type DesertCanyonBiomeMode,
  type DesertCanyonHandle,
  type DesertCanyonSample,
  type DesertCanyonTargets,
  type ExcavationBedHandle,
  type ExcavationBedSample,
  type ExcavationBedTargets,
  type ExcavationStratum,
  type HabitatAcousticsHandle,
  type HabitatBiomeKind,
  type HabitatRingInput,
  type MusicBloomKind,
  type ObsidianSteppeHandle,
  type ObsidianSteppeMode,
  type ObsidianSteppeSample,
  type ObsidianSteppeTargets,
  type PrecipitationKind,
  type RedwoodCanopyHandle,
  type RedwoodCanopyMode,
  type RedwoodCanopySample,
  type RedwoodCanopyTargets,
  type RingMusicProfile,
  type RingMusicSeedInput,
  type ShelterHearthHandle,
  type ShelterHearthSample,
  type ShelterHearthTargets,
  type ShelterMaterialKind,
  type SoaringWindHandle,
  type SoaringWindSample,
  type SoaringWindTargets,
  type StormFrontAudioHandle,
  type TidalEstuaryHandle,
  type TidalEstuaryMode,
  type TidalEstuarySample,
  type TidalEstuaryTargets,
  type TransitMaglevHandle,
  type TransitMaglevLineMode,
  type TransitMaglevSample,
  type TransitMaglevTargets,
  type TraversalAudioHandle,
  type TraversalMode,
  type TraversalSurface,
  type VolcanicGeothermalBiomeMode,
  type VolcanicGeothermalHandle,
  type VolcanicGeothermalSample,
  type VolcanicGeothermalTargets,
  type WaterAcousticsHandle,
  type WaterAcousticsSample,
  type WaterAcousticsTargets,
} from '@arcward/audio';
import { absS, type Condition, deltaPosS, type RingPos, type RingSpec } from '@arcward/core';

// Local mirrors of pure `@arcward/audio` scalar thresholds and string guards so `audio-director/boot.ts`
// does not eagerly pull all 19 `packages/audio/src/*/types.ts` modules into its static closure (#4765).
// Strictly pinned against canonical `@arcward/audio` exports in `lazy-engines.test.ts`.
const ALPINE_GLACIER_VACUUM_DENSITY = 0.02;
const AURORA_CHOIR_VACUUM_DENSITY = 0.005;
const BEACON_CHIMES_MAX_DISTANCE_M = 600;
const BEACON_CHIMES_MAX_SOURCES = 4;
const BEACON_CHIMES_VACUUM_DENSITY = 0.02;
const BUILDERS_GATE_VACUUM_DENSITY = 0.005;
const CAVE_DRIP_VACUUM_DENSITY = 0.005;
const CORAL_LAGOON_VACUUM_DENSITY = 0.005;
const CYLINDER_RESONANCE_VACUUM_DENSITY = 0.02;
const DESERT_CANYON_VACUUM_DENSITY = 0.02;
const EXCAVATION_BED_VACUUM_DENSITY = 0.005;
const OBSIDIAN_STEPPE_VACUUM_DENSITY = 0.005;
const REDWOOD_CANOPY_VACUUM_DENSITY = 0.005;
const SHELTER_HEARTH_VACUUM_DENSITY = 0.02;
const SOARING_WIND_VACUUM_DENSITY = 0.005;
const TIDAL_ESTUARY_VACUUM_DENSITY = 0.005;
const TRANSIT_MAGLEV_VACUUM_DENSITY = 0.005;
const VOLCANIC_GEOTHERMAL_VACUUM_DENSITY = 0.02;
const WATER_ACOUSTICS_SUBMERGED_ALT_M = -0.25;
const WATER_ACOUSTICS_VACUUM_DENSITY = 0.02;

/** Exported threshold mirror table for parity verification in `lazy-engines.test.ts`. */
export const AUDIO_DIRECTOR_THRESHOLD_MIRRORS = {
  ALPINE_GLACIER_VACUUM_DENSITY,
  AURORA_CHOIR_VACUUM_DENSITY,
  BEACON_CHIMES_MAX_DISTANCE_M,
  BEACON_CHIMES_MAX_SOURCES,
  BEACON_CHIMES_VACUUM_DENSITY,
  BUILDERS_GATE_VACUUM_DENSITY,
  CAVE_DRIP_VACUUM_DENSITY,
  CORAL_LAGOON_VACUUM_DENSITY,
  CYLINDER_RESONANCE_VACUUM_DENSITY,
  DESERT_CANYON_VACUUM_DENSITY,
  EXCAVATION_BED_VACUUM_DENSITY,
  OBSIDIAN_STEPPE_VACUUM_DENSITY,
  REDWOOD_CANOPY_VACUUM_DENSITY,
  SHELTER_HEARTH_VACUUM_DENSITY,
  SOARING_WIND_VACUUM_DENSITY,
  TIDAL_ESTUARY_VACUUM_DENSITY,
  TRANSIT_MAGLEV_VACUUM_DENSITY,
  VOLCANIC_GEOTHERMAL_VACUUM_DENSITY,
  WATER_ACOUSTICS_SUBMERGED_ALT_M,
  WATER_ACOUSTICS_VACUUM_DENSITY,
} as const;

function isBuildersGatePhase(v: unknown): v is BuildersGatePhase {
  return (
    v === 'on-ring' ||
    v === 'rim-port' ||
    v === 'launching' ||
    v === 'orbital' ||
    v === 'gate-transit'
  );
}

function isCaveAcousticTheme(v: unknown): v is CaveAcousticTheme {
  return (
    v === 'karst-cenote' ||
    v === 'root-hall' ||
    v === 'ember-tube' ||
    v === 'ice-grotto' ||
    v === 'metal-vault'
  );
}

function isExcavationStratum(v: unknown): v is ExcavationStratum {
  return v === 'soil' || v === 'basalt' || v === 'calcite' || v === 'builderAlloy';
}

function isShelterMaterialKind(v: unknown): v is ShelterMaterialKind {
  return v === 'timber' || v === 'stone' || v === 'composite';
}

function isTransitMaglevLineMode(v: unknown): v is TransitMaglevLineMode {
  return v === 'under-floor-tube' || v === 'rim-wall';
}

/** Canonical query flag name matching `AUDIO_DIRECTOR_FLAG` in `@arcward/audio`. */
export const AUDIO_DIRECTOR_WEB_FLAG = 'audio-director';

/** DOM CustomEvent dispatched on `document` whenever director status (mute, unlock, ring, mix) changes. */
export const AUDIO_DIRECTOR_STATUS_EVENT = 'arcward:audio-director-status';

/** Global window hook key exposing read-only status & mute controls for tools/console/WebMCP. */
export const AUDIO_DIRECTOR_GLOBAL_KEY = '__arcwardAudioDirector';

/** Collision-free keyboard shortcut (`Alt+Shift+D`) toggling master audio mute. */
export const AUDIO_DIRECTOR_MUTE_HOTKEY_CODE = 'KeyD';

/** Default light/world poll cadence in milliseconds (2 Hz, zero per-frame rAF cost). */
export const AUDIO_DIRECTOR_POLL_MS = 500;

/** Default base gain for the generative ambient music layer (scaled by `a11y.ambienceGain`). */
export const AUDIO_DIRECTOR_MUSIC_BASE_GAIN = 0.14;

/** Default base gain for `habitat-acoustics` (O'Neill FDN reverb + biome micro-ambience). */
export const AUDIO_DIRECTOR_HABITAT_BASE_GAIN = 0.15;

/** Default base gain for `traversal-audio` (6-surface footsteps, jump/land, glider/fly aero). */
export const AUDIO_DIRECTOR_TRAVERSAL_BASE_GAIN = 0.25;

/** Default base gain for `storm-audio` (precipitation beds & distance-delayed rolling thunder). */
export const AUDIO_DIRECTOR_STORM_BASE_GAIN = 0.28;

/** Default base gain for `biome-ambience` (5-layer coastal/forest/alpine/chorus/axial bed). */
export const AUDIO_DIRECTOR_BIOME_BASE_GAIN = 0.16;

/** Default base gain for `beacon-chimes` (spatial landmark, portal, cairn & axial-dock resonance). */
export const AUDIO_DIRECTOR_BEACON_BASE_GAIN = 0.22;

/** Nominal wrap-aligned cell spacing (metres) for deterministic nearby beacon landmarks. */
export const AUDIO_DIRECTOR_BEACON_CELL_M = 600;

/** Default base gain for `water-acoustics` (submerged hydrophone, wave-lap & cascade bed). */
export const AUDIO_DIRECTOR_WATER_BASE_GAIN = 0.18;

/** Default base gain for `cylinder-resonance` (O'Neill Coriolis hull bed, Option B glass shimmer & axial cavern air). */
export const AUDIO_DIRECTOR_CYLINDER_BASE_GAIN = 0.16;

/** Default base gain for `volcanic-geothermal` (fumarole steam vents, hydrothermal spring bubbles & caldera sub-tremor). */
export const AUDIO_DIRECTOR_VOLCANIC_BASE_GAIN = 0.16;

/** Default base gain for `alpine-glacier` (sub-ice creaks, ice-shelf calving, spindrift hiss & meltwater rivulets). */
export const AUDIO_DIRECTOR_GLACIER_BASE_GAIN = 0.17;

/** Default base gain for `desert-canyon` (singing sand dunes, aeolian rock-slot flutes, salt-crust crackle & saltation). */
export const AUDIO_DIRECTOR_DESERT_BASE_GAIN = 0.16;

/** Default base gain for `shelter-hearth` (M5 timber hearth fire, muffled exterior storm, settling creaks & beacon hum). */
export const AUDIO_DIRECTOR_SHELTER_BASE_GAIN = 0.18;

/** Default base gain for `builders-gate` (M6 orbital cabin vacuum hush, harmonic choir & rim launch rail). */
export const AUDIO_DIRECTOR_BUILDERS_GATE_BASE_GAIN = 0.17;

/** Default base gain for `maglev-transit` (M4 maglev coil hum, under-floor tube pass-by & rim wind shear). */
export const AUDIO_DIRECTOR_MAGLEV_BASE_GAIN = 0.25;

/** Default base gain for `soaring-wind` (M2/M6 airspeed wing-whistle, thermal updraft swell & cloud flutter). */
export const AUDIO_DIRECTOR_SOARING_WIND_BASE_GAIN = 0.16;

/** Default base gain for `excavation-bed` (M5 stratum excavation crunch, builder-alloy resonance & Option B glass guard). */
export const AUDIO_DIRECTOR_EXCAVATION_BASE_GAIN = 0.25;

/** Default base gain for `cave-drip` (M3 subterranean karst cavern draft, stalactite drips & Builders' undercroft hum). */
export const AUDIO_DIRECTOR_CAVE_DRIP_BASE_GAIN = 0.17;

/** Default base gain for `aurora-choir` (M3/M6 polar aurora curtain, shadow-square eclipse corona & Option B skylight choir). */
export const AUDIO_DIRECTOR_AURORA_CHOIR_BASE_GAIN = 0.14;

/** Minimum cooldown (ms) between automatic aurora corona glint impulses on storm onset. */
export const AUDIO_DIRECTOR_AURORA_GLINT_COOLDOWN_MS = 15_000;

/** Default base gain for `tidal-estuary` (M3 mangrove deltas, tidal flats, salt marshes & cenote basins). */
export const AUDIO_DIRECTOR_TIDAL_ESTUARY_BASE_GAIN = 0.16;

/** Minimum cooldown (ms) between automatic wetland arrival mud-bubble bursts. */
export const AUDIO_DIRECTOR_TIDAL_BUBBLE_COOLDOWN_MS = 18_000;

/** Default base gain for `redwood-canopy` (M3 old-growth redwood groves, cloud forests & mist ravines). */
export const AUDIO_DIRECTOR_REDWOOD_CANOPY_BASE_GAIN = 0.16;

/** Minimum cooldown (ms) between automatic canopy arrival condensate needle-drip bursts. */
export const AUDIO_DIRECTOR_REDWOOD_DRIP_COOLDOWN_MS = 18_000;

/** Default base gain for `obsidian-steppe` (M3 basalt wind-harps, obsidian plains, sea-stacks & mesa rims). */
export const AUDIO_DIRECTOR_OBSIDIAN_STEPPE_BASE_GAIN = 0.15;

/** Minimum cooldown (ms) between automatic basalt steppe arrival obsidian-shard clink bursts. */
export const AUDIO_DIRECTOR_OBSIDIAN_SHARD_COOLDOWN_MS = 18_000;

/** Default base gain for `coral-lagoon` (M3 shallow coral atoll surf, lagoon swell, snapping shrimp & reef bubbles). */
export const AUDIO_DIRECTOR_CORAL_LAGOON_BASE_GAIN = 0.16;

/** Minimum cooldown (ms) between automatic reef arrival snapping-shrimp crackle bursts. */
export const AUDIO_DIRECTOR_CORAL_SHRIMP_COOLDOWN_MS = 18_000;

/** Elapsed time (ms) after last dig yield before continuous excavation bed settles back to 0.0000 idle silence. */
export const EXCAVATION_ACTIVITY_DECAY_MS = 1_800;

/** Minimum cooldown (ms) between automatic coupled-storm thunder claps. */
export const AUDIO_DIRECTOR_THUNDER_COOLDOWN_MS = 12_000;

/** Reference wind speed (m/s) mapping to normalized `windIntensity = 1`. */
export const WIND_INTENSITY_FULL_MPS = 24;

/** Thresholds for detecting a shadow-square eclipse onset bloom (`'eclipse'`). */
export const ECLIPSE_SUNLIT_MIN = 0.55;
export const ECLIPSE_ONSET_SUN_MAX = 0.18;
export const ECLIPSE_SKY_MIN = 0.08;
export const ECLIPSE_BLOOM_COOLDOWN_MS = 120_000;

/** Directional caption payload matching `@arcward/ui`'s `AudioCaptionCue` contract. */
export interface AudioCaptionDetail {
  readonly kind: string;
  readonly label: string;
  readonly direction: 'left' | 'center' | 'right';
  readonly pan: number;
  readonly intensity: number;
  readonly tsMs: number;
}

/** Live status snapshot for the `habitat-acoustics` AudioWorklet bridge. */
export interface AudioDirectorHabitatStatus {
  readonly active: boolean;
  readonly isEnclosedCylinder: boolean;
  readonly rt60S: number;
  readonly aglM: number;
  readonly stormIntensity: number;
  readonly reducedMotion: boolean;
}

/** Live status snapshot for the `traversal-audio` AudioWorklet bridge. */
export interface AudioDirectorTraversalStatus {
  readonly active: boolean;
  readonly mode: TraversalMode;
  readonly surface: TraversalSurface;
  readonly grounded: boolean;
  readonly speedMps: number;
  readonly verticalSpeedMps: number;
}

/** Live status snapshot for the `storm-audio` AudioWorklet bridge. */
export interface AudioDirectorStormStatus {
  readonly active: boolean;
  readonly precipitation: PrecipitationKind;
  readonly intensity: number;
  readonly windSpeedMps: number;
  readonly stormCellDistM: number;
  readonly airDensity: number;
}

/** Live status snapshot for the `biome-ambience` AudioWorklet bridge. */
export interface AudioDirectorBiomeStatus {
  readonly active: boolean;
  readonly coastalSurf: number;
  readonly canopyRustle: number;
  readonly alpineWind: number;
  readonly avianChorus: number;
  readonly cricketChorus: number;
  readonly axialHum: number;
  readonly inOptionBWindow: boolean;
  readonly submerged: boolean;
}

/** Live status snapshot for the `beacon-chimes` AudioWorklet bridge. */
export interface AudioDirectorBeaconStatus {
  readonly active: boolean;
  readonly activeSources: number;
  readonly nearestDistanceM: number | null;
  readonly nearestCategory: BeaconChimeCategory | null;
  readonly airDensity: number;
  readonly baseRootHz: number;
}

/** Live status snapshot for the `water-acoustics` AudioWorklet bridge. */
export interface AudioDirectorWaterStatus {
  readonly active: boolean;
  readonly submerged: boolean;
  readonly hydrophoneRumble: number;
  readonly waveLap: number;
  readonly cascadeHiss: number;
  readonly inOptionBWindow: boolean;
  readonly airDensity: number;
}

/** Live status snapshot for the `cylinder-resonance` AudioWorklet bridge. */
export interface AudioDirectorCylinderStatus {
  readonly active: boolean;
  readonly coriolisBed: number;
  readonly coriolisBaseHz: number;
  readonly landDampTone: number;
  readonly windowShimmer: number;
  readonly axialCavernAir: number;
  readonly inOptionBWindow: boolean;
  readonly axialRatio: number;
  readonly airDensity: number;
}

/** Live status snapshot for the `volcanic-geothermal` AudioWorklet bridge. */
export interface AudioDirectorVolcanicStatus {
  readonly active: boolean;
  readonly biomeMode: VolcanicGeothermalBiomeMode;
  readonly fumaroleSteam: number;
  readonly springBubbles: number;
  readonly calderaTremor: number;
  readonly inOptionBWindow: boolean;
  readonly airDensity: number;
}

/** Live status snapshot for the `alpine-glacier` AudioWorklet bridge. */
export interface AudioDirectorGlacierStatus {
  readonly active: boolean;
  readonly biomeMode: AlpineGlacierBiomeMode;
  readonly subIceCreak: number;
  readonly calvingRate: number;
  readonly spindriftHiss: number;
  readonly meltRivulet: number;
  readonly inOptionBWindow: boolean;
  readonly airDensity: number;
}

/** Live status snapshot for the `desert-canyon` AudioWorklet bridge. */
export interface AudioDirectorDesertStatus {
  readonly active: boolean;
  readonly biomeMode: DesertCanyonBiomeMode;
  readonly singingDune: number;
  readonly canyonWhistle: number;
  readonly saltCrackle: number;
  readonly sandSaltation: number;
  readonly inOptionBWindow: boolean;
  readonly airDensity: number;
}

/** Live status snapshot for the `shelter-hearth` M5 modular shelter AudioWorklet bridge. */
export interface AudioDirectorShelterStatus {
  readonly active: boolean;
  readonly enclosure: number;
  readonly hearthLit: boolean;
  readonly hearthWarmth: number;
  readonly material: ShelterMaterialKind;
  readonly beaconLit: boolean;
  readonly pressurized: boolean;
  readonly emberBed: number;
  readonly muffledStorm: number;
  readonly stormCutoffHz: number;
  readonly structureCreak: number;
  readonly beaconResonance: number;
  readonly inOptionBWindow: boolean;
  readonly airDensity: number;
}

/** Live status snapshot for the `builders-gate` M6 orbital cabin, choir & rim-launch AudioWorklet bridge. */
export interface AudioDirectorBuildersGateStatus {
  readonly active: boolean;
  readonly phase: BuildersGatePhase;
  readonly cabinPressurized: boolean;
  readonly airDensity: number;
  readonly gateProximity: number;
  readonly railCharge: number;
  readonly speedFactor: number;
  readonly orbitalHush: number;
  readonly gateChoir: number;
  readonly orbitalCabinHush: number;
  readonly railResonance: number;
  readonly railHz: number;
  readonly exteriorVacuumSilent: boolean;
}

/** Live status snapshot for the `maglev-transit` M4 maglev & under-floor tube AudioWorklet bridge. */
export interface AudioDirectorMaglevStatus {
  readonly active: boolean;
  readonly lineMode: TransitMaglevLineMode;
  readonly speedMps: number;
  readonly braking: number;
  readonly cabinPressurized: boolean;
  readonly airDensity: number;
  readonly coilHum: number;
  readonly coilHz: number;
  readonly tubeWhoosh: number;
  readonly rimWindShear: number;
  readonly bulkheadRateHz: number;
  readonly brakeWhine: number;
}

/** Live status snapshot for the `soaring-wind` M2/M6 atmospheric flight & thermal AudioWorklet bridge. */
export interface AudioDirectorSoaringWindStatus {
  readonly active: boolean;
  readonly airspeedMps: number;
  readonly altitudeM: number;
  readonly airDensity: number;
  readonly effectiveDensity: number;
  readonly vacuumSilent: boolean;
  readonly thermalLift: number;
  readonly cloudMoisture: number;
  readonly bankRad: number;
  readonly wingWhistle: number;
  readonly wingWhistleHz: number;
  readonly thermalSwell: number;
  readonly cloudFlutter: number;
}

/** Live status snapshot for the `excavation-bed` M5 stratum excavation & Option B glass-guard AudioWorklet bridge. */
export interface AudioDirectorExcavationStatus {
  readonly active: boolean;
  readonly stratum: ExcavationStratum;
  readonly digIntensity: number;
  readonly depthM: number;
  readonly airDensity: number;
  readonly inVacuum: boolean;
  readonly surfaceCrunch: number;
  readonly crunchHz: number;
  readonly airborneDust: number;
  readonly solidConduct: number;
  readonly alloyShimmer: number;
}

/** Live status snapshot for the `cave-drip` M3 subterranean karst cavern & Builders' undercroft AudioWorklet bridge. */
export interface AudioDirectorCaveDripStatus {
  readonly active: boolean;
  readonly theme: CaveAcousticTheme;
  readonly enclosure: number;
  readonly wetness: number;
  readonly depthM: number;
  readonly undercroft: number;
  readonly airDensity: number;
  readonly inOptionBWindow: boolean;
  readonly vacuumSilent: boolean;
  readonly cavernDraft: number;
  readonly dripRateHz: number;
  readonly undercroftHum: number;
}

/** Live status snapshot for the `aurora-choir` M3/M6 magnetospheric aurora & shadow-square eclipse AudioWorklet bridge. */
export interface AudioDirectorAuroraChoirStatus {
  readonly active: boolean;
  readonly mode: AuroraChoirMode;
  readonly auroraIntensity: number;
  readonly eclipseDepth: number;
  readonly nightFactor: number;
  readonly altitudeM: number;
  readonly airDensity: number;
  readonly wrecked: boolean;
  readonly inOptionBWindow: boolean;
  readonly vacuumSilent: boolean;
  readonly choirLevel: number;
  readonly whisperLevel: number;
  readonly glintRateHz: number;
  readonly windowTransmission: number;
}

/** Live status snapshot for the `tidal-estuary` M3 coastal wetland & brackish estuary AudioWorklet bridge. */
export interface AudioDirectorTidalEstuaryStatus {
  readonly active: boolean;
  readonly mode: TidalEstuaryMode;
  readonly wetlandPresence: number;
  readonly tideSurge: number;
  readonly windSpeedMps: number;
  readonly duskFactor: number;
  readonly airDensity: number;
  readonly wrecked: boolean;
  readonly inOptionBWindow: boolean;
  readonly vacuumSilent: boolean;
  readonly optionBSilent: boolean;
  readonly reedLevel: number;
  readonly tideLevel: number;
  readonly bubbleRateHz: number;
  readonly callRateHz: number;
}

/** Live status snapshot for the `redwood-canopy` M3 old-growth redwood & cloud-forest AudioWorklet bridge. */
export interface AudioDirectorRedwoodCanopyStatus {
  readonly active: boolean;
  readonly mode: RedwoodCanopyMode;
  readonly canopyDensity: number;
  readonly mistMoisture: number;
  readonly windSpeedMps: number;
  readonly duskFactor: number;
  readonly airDensity: number;
  readonly wrecked: boolean;
  readonly inOptionBWindow: boolean;
  readonly vacuumSilent: boolean;
  readonly optionBSilent: boolean;
  readonly needleLevel: number;
  readonly trunkLevel: number;
  readonly dripRateHz: number;
  readonly callRateHz: number;
}

/** Live status snapshot for the `obsidian-steppe` M3 columnar basalt & volcanic-glass AudioWorklet bridge. */
export interface AudioDirectorObsidianSteppeStatus {
  readonly active: boolean;
  readonly mode: ObsidianSteppeMode;
  readonly steppePresence: number;
  readonly mineralDryness: number;
  readonly windSpeedMps: number;
  readonly thermalShift: number;
  readonly airDensity: number;
  readonly wrecked: boolean;
  readonly inOptionBWindow: boolean;
  readonly vacuumSilent: boolean;
  readonly optionBSilent: boolean;
  readonly harpLevel: number;
  readonly humLevel: number;
  readonly shardRateHz: number;
  readonly columnRateHz: number;
}

/** Live status snapshot for the `coral-lagoon` M3 shallow coral atoll & bioluminescent reef AudioWorklet bridge. */
export interface AudioDirectorCoralLagoonStatus {
  readonly active: boolean;
  readonly mode: CoralLagoonMode;
  readonly lagoonPresence: number;
  readonly reefVitality: number;
  readonly windSpeedMps: number;
  readonly duskFactor: number;
  readonly airDensity: number;
  readonly wrecked: boolean;
  readonly inOptionBWindow: boolean;
  readonly vacuumSilent: boolean;
  readonly optionBSilent: boolean;
  readonly surfLevel: number;
  readonly swellLevel: number;
  readonly shrimpRateHz: number;
  readonly bubbleRateHz: number;
}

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

/** Deterministic tracker for detecting sunlit -> shadow-square eclipse onset transitions. */
export interface EclipseTracker {
  wasSunlit: boolean;
  inEclipse: boolean;
  lastEclipseBloomMs: number;
}

export function createEclipseTracker(): EclipseTracker {
  return {
    wasSunlit: false,
    inEclipse: false,
    lastEclipseBloomMs: Number.NEGATIVE_INFINITY,
  };
}

export function clamp01(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.min(value, 1);
}

const CONDITION_AGE: Readonly<Record<Condition, number>> = {
  pristine: 0.15,
  weathered: 0.45,
  failing: 0.75,
  wrecked: 0.95,
};

/** Extracts `@arcward/audio` `RingMusicSeedInput` from a live `RingSpec` (mapping nested `star.starClass` & `condition` patina). */
export function ringSpecToMusicSeed(spec: RingSpec | null | undefined): RingMusicSeedInput | null {
  if (!spec || typeof spec !== 'object') return null;
  const age =
    typeof spec.condition === 'string' && Object.hasOwn(CONDITION_AGE, spec.condition)
      ? CONDITION_AGE[spec.condition]
      : undefined;
  return {
    seed: spec.seed,
    starClass: spec.star?.starClass,
    ringClass: spec.ringClass,
    radiusM: spec.radiusM,
    age,
  };
}

/** Maps live wind speed (m/s) to normalized `[0, 1]` ambient music wind intensity. */
export function windSpeedToIntensity(windSpeedMps: number): number {
  if (!Number.isFinite(windSpeedMps) || windSpeedMps <= 0) return 0;
  return clamp01(windSpeedMps / WIND_INTENSITY_FULL_MPS);
}

/** Extracts `@arcward/audio` `HabitatRingInput` from a live `RingSpec` (O'Neill caps vs open rim). */
export function ringSpecToHabitatRing(spec: RingSpec | null | undefined): HabitatRingInput | null {
  if (!spec || typeof spec !== 'object') return null;
  return {
    seed: spec.seed,
    ends: spec.ends,
    bands: spec.bands,
    radiusM: spec.radiusM,
    widthM: spec.widthM,
    gravityG: spec.gravityG,
    atmosphere: spec.atmosphere,
  };
}

/** Maps an `arcward:weather` event detail payload to normalized `[0, 1]` storm intensity. */
export function weatherDetailToStormIntensity(detail: Record<string, unknown>): number | null {
  if (typeof detail.stormIntensity === 'number' && Number.isFinite(detail.stormIntensity)) {
    return clamp01(detail.stormIntensity);
  }
  if (typeof detail.severity === 'string') {
    const s = detail.severity.toLowerCase();
    if (s === 'storm' || s === 'warning' || s === 'severe') return 0.85;
    if (s === 'gale' || s === 'watch') return 0.45;
    if (s === 'rain' || s === 'squall' || s === 'breeze') return 0.25;
    return 0;
  }
  if (typeof detail.precipitation === 'number' && Number.isFinite(detail.precipitation)) {
    return clamp01(detail.precipitation);
  }
  if (typeof detail.precipRate === 'number' && Number.isFinite(detail.precipRate)) {
    return clamp01(detail.precipRate);
  }
  return null;
}

/** Normalized storm-front sample extracted from `arcward:weather` or `arcward:weather-coupled`. */
export interface StormWeatherSnapshot {
  readonly precipitation: PrecipitationKind;
  readonly intensity: number;
  readonly windSpeedMps: number;
  readonly stormCellDistM: number;
  readonly stormAzRad: number | null;
  readonly airDensity: number;
}

/**
 * Extracts a sanitized `StormWeatherSnapshot` from either `WeatherHudSnapshot` (`arcward:weather`),
 * `WeatherCoupledDetail` (`arcward:weather-coupled`), or minimal synthetic `{ windSpeedMps, severity }`
 * payloads, enforcing strict vacuum airDensity caps from the active `RingSpec`.
 */
export function extractStormWeatherSample(
  detail: Record<string, unknown>,
  specAirDensity = 1,
): StormWeatherSnapshot {
  const sampleObj =
    detail.sample && typeof detail.sample === 'object' && !Array.isArray(detail.sample)
      ? (detail.sample as Record<string, unknown>)
      : detail;

  const rawKind =
    typeof sampleObj.precipKind === 'string'
      ? sampleObj.precipKind.toLowerCase()
      : typeof sampleObj.precipitation === 'string'
        ? sampleObj.precipitation.toLowerCase()
        : '';

  const isExplicitNone = rawKind === 'none' || rawKind === 'clear';
  const precipitation: PrecipitationKind =
    rawKind === 'snow' || rawKind === 'sleet'
      ? 'snow'
      : rawKind === 'dust' || rawKind === 'sand'
        ? 'dust'
        : 'rain';

  let windSpeedMps = 0;
  if (typeof sampleObj.windSpeedMps === 'number' && Number.isFinite(sampleObj.windSpeedMps)) {
    windSpeedMps = Math.max(0, Math.min(60, sampleObj.windSpeedMps));
  } else if (
    typeof sampleObj.windS_mps === 'number' &&
    Number.isFinite(sampleObj.windS_mps) &&
    typeof sampleObj.windU_mps === 'number' &&
    Number.isFinite(sampleObj.windU_mps)
  ) {
    windSpeedMps = Math.max(0, Math.min(60, Math.hypot(sampleObj.windS_mps, sampleObj.windU_mps)));
  } else if (typeof detail.windSpeedMps === 'number' && Number.isFinite(detail.windSpeedMps)) {
    windSpeedMps = Math.max(0, Math.min(60, detail.windSpeedMps));
  }

  let stormCellDistM = 50_000;
  if (typeof sampleObj.stormCellDistM === 'number' && Number.isFinite(sampleObj.stormCellDistM)) {
    stormCellDistM = Math.max(0, Math.min(50_000, sampleObj.stormCellDistM));
  } else if (typeof detail.stormCellDistM === 'number' && Number.isFinite(detail.stormCellDistM)) {
    stormCellDistM = Math.max(0, Math.min(50_000, detail.stormCellDistM));
  }

  const stormAzRad =
    typeof sampleObj.stormAzRad === 'number' && Number.isFinite(sampleObj.stormAzRad)
      ? sampleObj.stormAzRad
      : typeof detail.stormAzRad === 'number' && Number.isFinite(detail.stormAzRad)
        ? detail.stormAzRad
        : null;

  let intensity = 0;
  if (isExplicitNone) {
    intensity = 0;
  } else if (typeof sampleObj.precipRate === 'number' && Number.isFinite(sampleObj.precipRate)) {
    intensity = clamp01(sampleObj.precipRate);
  } else if (typeof detail.precipRate === 'number' && Number.isFinite(detail.precipRate)) {
    intensity = clamp01(detail.precipRate);
  } else {
    intensity = weatherDetailToStormIntensity(detail) ?? 0;
  }

  const safeSpecDensity = Number.isFinite(specAirDensity)
    ? Math.max(0, Math.min(4, specAirDensity))
    : 1;
  const rawSampleDensity =
    typeof sampleObj.airDensity === 'number' && Number.isFinite(sampleObj.airDensity)
      ? Math.max(0, Math.min(4, sampleObj.airDensity))
      : safeSpecDensity;
  // Airless rings (spec density <= 0.01) always enforce strict 0.0000 vacuum silence.
  const airDensity = safeSpecDensity <= 0.01 ? 0 : rawSampleDensity;

  return {
    precipitation,
    intensity: airDensity <= 0.01 ? 0 : intensity,
    windSpeedMps,
    stormCellDistM,
    stormAzRad,
    airDensity,
  };
}

/**
 * Returns true when circumferential coordinate `worldS` lies on an O'Neill Option B glass window
 * strip (`ends === 'caps' && bands >= 2`), handling both even (`6`) and odd (`3`) band counts
 * identically to `packages/render/src/sky/oneill.ts`.
 */
export function isWorldSInOptionBWindow(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'circumferenceM'> | null | undefined,
  worldS: number,
): boolean {
  if (
    !Number.isFinite(worldS) ||
    spec?.ends !== 'caps' ||
    typeof spec.bands !== 'number' ||
    !Number.isFinite(spec.bands) ||
    spec.bands < 2 ||
    typeof spec.circumferenceM !== 'number' ||
    !Number.isFinite(spec.circumferenceM) ||
    spec.circumferenceM <= 0
  ) {
    return false;
  }
  const circ = spec.circumferenceM;
  const wrappedS = ((worldS % circ) + circ) % circ;
  const n = Math.floor(spec.bands);
  const stripCount = n % 2 === 0 ? n : n * 2;
  const stripIndex = Math.floor((wrappedS / circ) * stripCount) % stripCount;
  return stripIndex % 2 === 1;
}

/** Returns true when `pos` lies over an O'Neill Option B transparent window strip (`ends === 'caps' && bands >= 2`). */
export function isPoseInOptionBWindow(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'circumferenceM'> | null | undefined,
  pos: RingPos | null | undefined,
): boolean {
  if (!pos) return false;
  return isWorldSInOptionBWindow(spec, absS(pos));
}

/** World-space spatial landmark / cairn / portal / axial-dock candidate for `beacon-chimes`. */
export interface BeaconLandmarkCandidate {
  readonly id: number;
  readonly category: BeaconChimeCategory;
  /** Ring-space position (`ts0`, `s`, `u`, `h`). */
  readonly pos: RingPos;
  /** Optional deterministic seed for pentatonic note selection. */
  readonly seed?: number;
  /** Optional presence weight in `[0, 1]` (default `1`). */
  readonly strength?: number;
  /** True for elevated zero-G axial-hub docks (exempt from surface Option B strip masking). */
  readonly isAxialDock?: boolean;
}

export interface BuildBeaconChimeParamsInput {
  readonly spec: RingSpec | null | undefined;
  readonly pos: RingPos | null | undefined;
  readonly listenerYawRad: number;
  readonly velS?: number;
  readonly velU?: number;
  readonly velH?: number;
  readonly gain: number;
  readonly baseRootHz?: number;
  readonly reducedMotion: boolean;
  readonly monoAudio: boolean;
  /** Optional explicit candidates (e.g. injected landmarks/cairns/portals); defaults to deterministic ring grid. */
  readonly candidates?: readonly BeaconLandmarkCandidate[] | null;
}

function hashBeaconCell(seed: number, cs: number, cu: number): number {
  let h = (seed ^ Math.imul(cs | 0, 0x27d4_eb2d) ^ Math.imul(cu | 0, 0x1656_67b1)) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x85eb_ca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2_ae35) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

function ringSpecSeedUint32(
  spec: Pick<RingSpec, 'seed'> | null | undefined,
  fallback: number,
): number {
  const rawSeed: unknown = spec?.seed;
  if (typeof rawSeed === 'bigint') {
    return Number(BigInt.asUintN(32, rawSeed)) >>> 0 || fallback;
  }
  if (typeof rawSeed === 'number' && Number.isFinite(rawSeed)) {
    return rawSeed >>> 0 || fallback;
  }
  if (typeof rawSeed === 'string' && rawSeed.length > 0) {
    let h = 2166136261;
    for (let i = 0; i < rawSeed.length; i++) {
      h ^= rawSeed.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0 || fallback;
  }
  return fallback;
}

function pickDeterministicBeaconCategory(
  hash: number,
  isEnclosedCylinder: boolean,
): BeaconChimeCategory {
  const bucket = hash % 16;
  if (isEnclosedCylinder) {
    if (bucket < 6) return 'station';
    if (bucket < 10) return 'ruin';
    if (bucket < 14) return 'cairn';
    return 'portal';
  }
  if (bucket < 6) return 'ruin';
  if (bucket < 11) return 'cairn';
  if (bucket < 14) return 'station';
  return 'portal';
}

/**
 * Generates deterministic wrap-safe nearby landmarks, cairns, portals, and O'Neill axial-hub
 * docks around `pos`, automatically excluding surface landmarks on Option B glass window strips.
 */
export function generateDeterministicBeaconCandidates(
  spec: RingSpec | null | undefined,
  pos: RingPos | null | undefined,
): BeaconLandmarkCandidate[] {
  if (!pos || !Number.isFinite(pos.ts0) || !Number.isFinite(pos.s) || !Number.isFinite(pos.u)) {
    return [];
  }
  const seed = ringSpecSeedUint32(spec, 0x517c_c1b7);
  const rawCirc =
    typeof spec?.circumferenceM === 'number' &&
    Number.isFinite(spec.circumferenceM) &&
    spec.circumferenceM >= AUDIO_DIRECTOR_BEACON_CELL_M
      ? spec.circumferenceM
      : 0;
  const cellsAround =
    rawCirc > 0 ? Math.max(2, Math.round(rawCirc / AUDIO_DIRECTOR_BEACON_CELL_M)) : 0;
  const cellM = cellsAround > 0 ? rawCirc / cellsAround : AUDIO_DIRECTOR_BEACON_CELL_M;
  const halfW =
    typeof spec?.widthM === 'number' && Number.isFinite(spec.widthM) && spec.widthM > 0
      ? spec.widthM * 0.45
      : 100_000;
  const isCaps = spec?.ends === 'caps';
  const radiusM =
    typeof spec?.radiusM === 'number' && Number.isFinite(spec.radiusM) && spec.radiusM > 0
      ? spec.radiusM
      : 0;

  const rawCurS = absS(pos);
  const curS = rawCirc > 0 ? ((rawCurS % rawCirc) + rawCirc) % rawCirc : rawCurS;
  const curU = pos.u;
  const curH = Number.isFinite(pos.h) ? pos.h : 0;

  const baseCs = Math.floor(curS / cellM);
  const baseCu = Math.floor(curU / cellM);
  const out: BeaconLandmarkCandidate[] = [];

  for (let dsCell = -1; dsCell <= 1; dsCell++) {
    for (let duCell = -1; duCell <= 1; duCell++) {
      const csRaw = baseCs + dsCell;
      const cs = cellsAround > 0 ? ((csRaw % cellsAround) + cellsAround) % cellsAround : csRaw;
      const cu = baseCu + duCell;
      const h0 = hashBeaconCell(seed, cs, cu);
      if ((h0 & 3) === 0) continue;
      const h1 = hashBeaconCell(seed ^ 0x9e37_79b9, cs, cu);
      const h2 = hashBeaconCell(seed ^ 0x85eb_ca6b, cs, cu);
      const candWorldS = (cs + 0.15 + (h1 / 0xffff_ffff) * 0.7) * cellM;
      const candU = Math.max(
        -halfW,
        Math.min(halfW, (cu + 0.15 + (h2 / 0xffff_ffff) * 0.7) * cellM),
      );
      if (isWorldSInOptionBWindow(spec, candWorldS)) continue;

      const ts0 = Math.floor(candWorldS / 64);
      const localS = candWorldS - ts0 * 64;
      const category = pickDeterministicBeaconCategory(h0 >>> 2, isCaps);
      const strength = category === 'portal' ? 0.95 : category === 'station' ? 0.85 : 0.75;
      out.push({
        id: h0 & 0x7fff_ffff || 1,
        category,
        pos: { ts0, s: localS, u: candU, h: 12 },
        seed: h1 || 1,
        strength,
      });
    }
  }

  // O'Neill closed cylinders: zero-G spin-axis docking spine stations near `h ≈ radiusM`.
  if (isCaps && radiusM >= 400 && curH >= radiusM * 0.45) {
    const axialSpacing = 900;
    const baseAx = Math.floor(curU / axialSpacing);
    for (let da = -1; da <= 1; da++) {
      const idx = baseAx + da;
      const dockU = idx * axialSpacing;
      if (Math.abs(dockU) > halfW) continue;
      const hAx = hashBeaconCell(seed ^ 0xa5a5_5a5a, idx, 0);
      const ts0 = Math.floor(curS / 64);
      const localS = curS - ts0 * 64;
      out.push({
        id: ((hAx & 0x3fff_ffff) | 0x4000_0000) >>> 0,
        category: 'station',
        pos: { ts0, s: localS, u: dockU, h: radiusM },
        seed: hAx || 1,
        strength: 0.9,
        isAxialDock: true,
      });
    }
  }

  return out;
}

/**
 * Resolves up to `BEACON_CHIMES_MAX_SOURCES` (`4`) nearest audible landmark/cairn/portal/axial-dock
 * voices around `pos` with wrap-safe `deltaPosS` distance, camera-relative stereo azimuth, and
 * gentle flyby Doppler radial velocity (`< 0` approaching, `> 0` receding).
 */
export function resolveNearbyBeaconChimeSources(
  input: Pick<
    BuildBeaconChimeParamsInput,
    'spec' | 'pos' | 'listenerYawRad' | 'velS' | 'velU' | 'velH' | 'candidates'
  >,
): BeaconChimeSourceInput[] {
  const spec = input.spec;
  const pos = input.pos;
  if (!pos || !Number.isFinite(pos.ts0) || !Number.isFinite(pos.s) || !Number.isFinite(pos.u)) {
    return [];
  }
  const rawDensity = spec?.atmosphere?.density;
  const airDensity =
    typeof rawDensity === 'number' && Number.isFinite(rawDensity)
      ? Math.max(0, Math.min(4, rawDensity))
      : 1;
  if (airDensity <= BEACON_CHIMES_VACUUM_DENSITY) {
    return [];
  }

  const circ =
    typeof spec?.circumferenceM === 'number' &&
    Number.isFinite(spec.circumferenceM) &&
    spec.circumferenceM > 0
      ? spec.circumferenceM
      : 0;
  const yaw = Number.isFinite(input.listenerYawRad) ? input.listenerYawRad : 0;
  const cosYaw = Math.cos(yaw);
  const sinYaw = Math.sin(yaw);
  const velS = Number.isFinite(input.velS) ? (input.velS as number) : 0;
  const velU = Number.isFinite(input.velU) ? (input.velU as number) : 0;
  const velH = Number.isFinite(input.velH) ? (input.velH as number) : 0;
  const curH = Number.isFinite(pos.h) ? pos.h : 0;

  const candidates =
    input.candidates !== undefined && input.candidates !== null
      ? input.candidates
      : generateDeterministicBeaconCandidates(spec, pos);

  const resolved: BeaconChimeSourceInput[] = [];
  for (let i = 0; i < candidates.length; i++) {
    const cand = candidates[i];
    if (!cand?.pos) continue;
    if (!cand.isAxialDock && isPoseInOptionBWindow(spec, cand.pos)) continue;

    const ds =
      circ > 0
        ? deltaPosS(pos, cand.pos, circ)
        : (cand.pos.ts0 - pos.ts0) * 64 + (cand.pos.s - pos.s);
    const du = cand.pos.u - pos.u;
    const dh = (Number.isFinite(cand.pos.h) ? cand.pos.h : curH) - curH;
    const distanceM = Math.hypot(ds, du, dh);
    if (!Number.isFinite(distanceM) || distanceM >= BEACON_CHIMES_MAX_DISTANCE_M) continue;

    // Camera-relative azimuth matching `acousticCueToCaptionDetail`:
    // forward = (cos(yaw), sin(yaw)), right = (-sin(yaw), cos(yaw)).
    const fwd = cosYaw * ds + sinYaw * du;
    const right = -sinYaw * ds + cosYaw * du;
    const azimuthRad = Math.hypot(fwd, right) > 1e-4 ? Math.atan2(right, fwd) : 0;

    // Rate of change of distance: negative when approaching (Doppler pitch rises).
    let radialVelocityMps = 0;
    if (distanceM > 1e-3) {
      const rawRadial = -(velS * ds + velU * du + velH * dh) / distanceM;
      if (Number.isFinite(rawRadial)) {
        radialVelocityMps =
          Math.abs(rawRadial) < 1e-6 ? 0 : Math.max(-120, Math.min(120, rawRadial));
      }
    }

    resolved.push({
      id: cand.id,
      category: cand.category,
      distanceM,
      azimuthRad,
      radialVelocityMps,
      seed: cand.seed,
      strength: cand.strength ?? 1,
    });
  }

  resolved.sort((a, b) => a.distanceM - b.distanceM || (a.id ?? 0) - (b.id ?? 0));
  return resolved.slice(0, BEACON_CHIMES_MAX_SOURCES);
}

/** Maps live RingSpec, pose, velocity, harmonic key & a11y mix into `BeaconChimeParams`. */
export function buildBeaconChimeParams(input: BuildBeaconChimeParamsInput): BeaconChimeParams {
  const spec = input.spec;
  const rawDensity = spec?.atmosphere?.density;
  const airDensity =
    typeof rawDensity === 'number' && Number.isFinite(rawDensity)
      ? Math.max(0, Math.min(4, rawDensity))
      : 1;
  const safeAirDensity = airDensity <= BEACON_CHIMES_VACUUM_DENSITY ? 0 : airDensity;
  const rawRoot = input.baseRootHz;
  const baseRootHz =
    typeof rawRoot === 'number' && Number.isFinite(rawRoot)
      ? Math.max(110, Math.min(440, rawRoot))
      : 220;
  const sources = safeAirDensity <= 0 ? [] : resolveNearbyBeaconChimeSources(input);

  return {
    airDensity: safeAirDensity,
    gain: Number.isFinite(input.gain) ? Math.max(0, Math.min(2, input.gain)) : 0,
    baseRootHz,
    reducedMotion: Boolean(input.reducedMotion),
    monoAudio: Boolean(input.monoAudio),
    seed: ringSpecSeedUint32(spec, 0x9e37_79b9),
    sources,
  };
}

/** Resolves live `AudioDirectorBeaconStatus` from `BeaconChimeParams` and active flag. */
export function resolveAudioDirectorBeaconStatus(
  active: boolean,
  params: Readonly<BeaconChimeParams>,
): AudioDirectorBeaconStatus {
  const nearest = params.sources[0];
  return {
    active,
    activeSources: params.airDensity <= BEACON_CHIMES_VACUUM_DENSITY ? 0 : params.sources.length,
    nearestDistanceM:
      params.airDensity > BEACON_CHIMES_VACUUM_DENSITY && nearest
        ? Math.round(nearest.distanceM * 10) / 10
        : null,
    nearestCategory:
      params.airDensity > BEACON_CHIMES_VACUUM_DENSITY && nearest ? nearest.category : null,
    airDensity: params.airDensity,
    baseRootHz: params.baseRootHz,
  };
}

/** Water-prominence profile per pluggable world generator for `water-acoustics`. */
export interface GeneratorWaterProfile {
  readonly shoreBoost: number;
  readonly cascadeBoost: number;
  readonly minOcean: number;
}

const GENERATOR_WATER_PROFILES: Readonly<Record<string, GeneratorWaterProfile>> = {
  'braided-delta-v1': { shoreBoost: 1.0, cascadeBoost: 0.78, minOcean: 0.35 },
  'coral-atoll-v1': { shoreBoost: 1.0, cascadeBoost: 0.15, minOcean: 0.6 },
  'archipelago-v1': { shoreBoost: 0.95, cascadeBoost: 0.2, minOcean: 0.55 },
  'alpine-fjord-v1': { shoreBoost: 0.8, cascadeBoost: 0.85, minOcean: 0.28 },
  'karst-towers-v1': { shoreBoost: 0.75, cascadeBoost: 0.85, minOcean: 0.25 },
  'canyon-rift-v1': { shoreBoost: 0.5, cascadeBoost: 0.75, minOcean: 0.15 },
  'terraced-garden-v1': { shoreBoost: 0.7, cascadeBoost: 0.8, minOcean: 0.25 },
  'basalt-columns-v1': { shoreBoost: 0.95, cascadeBoost: 0.45, minOcean: 0.45 },
  'glacial-icecap-v1': { shoreBoost: 0.35, cascadeBoost: 0.1, minOcean: 0.2 },
  'desert-dunes-v1': { shoreBoost: 0.08, cascadeBoost: 0, minOcean: 0 },
  'mesa-buttes-v1': { shoreBoost: 0.1, cascadeBoost: 0, minOcean: 0 },
};

const DEFAULT_GENERATOR_WATER_PROFILE: Readonly<GeneratorWaterProfile> = {
  shoreBoost: 0.75,
  cascadeBoost: 0.32,
  minOcean: 0,
};

/** Resolves shoreline & waterfall-cascade prominence for a pluggable world generator ID. */
export function resolveGeneratorWaterProfile(
  generatorId: string | null | undefined,
): GeneratorWaterProfile {
  if (typeof generatorId === 'string' && Object.hasOwn(GENERATOR_WATER_PROFILES, generatorId)) {
    return GENERATOR_WATER_PROFILES[generatorId] as GeneratorWaterProfile;
  }
  return DEFAULT_GENERATOR_WATER_PROFILE;
}

export interface BuildWaterAcousticsInput {
  readonly spec: RingSpec | null | undefined;
  readonly pos: RingPos | null | undefined;
  readonly altitudeM: number;
  readonly groundH: number;
  readonly windIntensity: number;
  readonly stormIntensity: number;
  readonly gain: number;
  readonly reducedMotion: boolean;
  readonly monoAudio: boolean;
}

/**
 * Maps live RingSpec, pluggable generator water profile, pose, terrain elevation, altitude,
 * wind/storm energy, Option B strip state, and a11y mix into a `WaterAcousticsSample`.
 */
export function buildWaterAcousticsSample(input: BuildWaterAcousticsInput): WaterAcousticsSample {
  const spec = input.spec;
  const altitudeM = Number.isFinite(input.altitudeM) ? input.altitudeM : 12;
  const groundH = Number.isFinite(input.groundH) ? input.groundH : 10;
  const aglM = Math.max(0, altitudeM - groundH);
  const rawDensity = spec?.atmosphere?.density;
  const airDensity =
    typeof rawDensity === 'number' && Number.isFinite(rawDensity)
      ? Math.max(0, Math.min(4, rawDensity))
      : 1;
  const safeAirDensity = airDensity <= WATER_ACOUSTICS_VACUUM_DENSITY ? 0 : airDensity;
  const inOptionBWindow = isPoseInOptionBWindow(spec, input.pos);
  const wrecked = spec?.condition === 'wrecked';
  const genId =
    typeof (spec as { generator?: unknown } | null | undefined)?.generator === 'string'
      ? ((spec as { generator?: string }).generator as string)
      : undefined;
  const profile = resolveGeneratorWaterProfile(genId);

  const rawOcean =
    typeof spec?.oceanFraction === 'number' && Number.isFinite(spec.oceanFraction)
      ? clamp01(spec.oceanFraction)
      : 0.4;
  // Dry arid generators (`desert-dunes-v1`, `mesa-buttes-v1`) honor explicit low oceanFraction cleanly.
  const oceanFraction =
    safeAirDensity <= 0 ? 0 : Math.max(rawOcean, wrecked ? 0 : profile.minOcean);

  const submerged =
    safeAirDensity > 0 &&
    !inOptionBWindow &&
    oceanFraction > 0.02 &&
    altitudeM < WATER_ACOUSTICS_SUBMERGED_ALT_M;

  // Altitude attenuation: both shore wave-lap and river/waterfall cascade fade smoothly aloft.
  const aglFade = clamp01(1 - aglM / 180);
  const nearWaterDatum = groundH <= 18 ? clamp01(1 - Math.max(0, groundH - 1) / 17) : 0;
  const shoreProximity =
    safeAirDensity <= 0 || inOptionBWindow || submerged || oceanFraction <= 0.02
      ? 0
      : clamp01(nearWaterDatum * aglFade * profile.shoreBoost);

  // River/waterfall cascade proximity peaks along gorges/deltas/fjords below 140 m ground & 160 m AGL.
  const cascadeZone =
    groundH >= -8 && groundH <= 140 ? clamp01(1 - Math.max(0, groundH - 25) / 115) : 0;
  const cascadeProximity =
    safeAirDensity <= 0 || inOptionBWindow || submerged || profile.cascadeBoost <= 0
      ? 0
      : clamp01(cascadeZone * clamp01(1 - aglM / 160) * profile.cascadeBoost);

  const waveEnergy = clamp01(
    0.28 + 0.55 * clamp01(input.windIntensity) + 0.35 * clamp01(input.stormIntensity),
  );

  return {
    altitudeM,
    submerged,
    oceanFraction,
    cascadeProximity,
    shoreProximity,
    waveEnergy,
    airDensity: safeAirDensity,
    inOptionBWindow,
    wrecked,
    gain: Number.isFinite(input.gain) ? Math.max(0, Math.min(2, input.gain)) : 0,
    reducedMotion: Boolean(input.reducedMotion),
    monoAudio: Boolean(input.monoAudio),
    seed: ringSpecSeedUint32(spec, 0x517c_c1b7),
  };
}

/** Resolves live `AudioDirectorWaterStatus` from a `WaterAcousticsSample` and active flag. */
export function resolveAudioDirectorWaterStatus(
  active: boolean,
  sample: Readonly<WaterAcousticsSample>,
  precomputed?: Readonly<WaterAcousticsTargets> | null,
): AudioDirectorWaterStatus {
  const t = precomputed ?? computeWaterAcousticsTargets(sample);
  return {
    active,
    submerged: t.submerged,
    hydrophoneRumble: t.hydrophoneRumble,
    waveLap: t.waveLap,
    cascadeHiss: t.cascadeHiss,
    inOptionBWindow: sample.inOptionBWindow,
    airDensity: sample.airDensity,
  };
}

export interface BuildCylinderResonanceInput {
  readonly spec: RingSpec | null | undefined;
  readonly pos: RingPos | null | undefined;
  readonly altitudeM: number;
  readonly gain: number;
  readonly reducedMotion: boolean;
  readonly monoAudio: boolean;
}

/**
 * Maps live RingSpec, wrap-safe circumferential `sNorm`, Option B strip state (even `6` & odd `3`
 * bands normalized to `3L+3W`), altitude, atmosphere density, and a11y mix into a
 * `CylinderResonanceSample` (exact silent skip on open `'rim'` rings, airless vacuum, or wrecked hulks).
 */
export function buildCylinderResonanceSample(
  input: BuildCylinderResonanceInput,
): CylinderResonanceSample {
  const spec = input.spec;
  const ends: 'rim' | 'caps' = spec?.ends === 'caps' ? 'caps' : 'rim';
  const radiusM =
    typeof spec?.radiusM === 'number' && Number.isFinite(spec.radiusM) && spec.radiusM > 0
      ? spec.radiusM
      : 3_200;
  const gravityG =
    typeof spec?.gravityG === 'number' && Number.isFinite(spec.gravityG) && spec.gravityG >= 0
      ? Math.min(4, spec.gravityG)
      : 1;
  const bands =
    typeof spec?.bands === 'number' && Number.isFinite(spec.bands) && spec.bands >= 0
      ? Math.min(24, Math.floor(spec.bands))
      : 0;
  const circ =
    typeof spec?.circumferenceM === 'number' &&
    Number.isFinite(spec.circumferenceM) &&
    spec.circumferenceM > 0
      ? spec.circumferenceM
      : 0;
  const rawS = input.pos ? absS(input.pos) : 0;
  const sNorm = circ > 0 && Number.isFinite(rawS) ? (((rawS % circ) + circ) % circ) / circ : 0;
  const rawDensity = spec?.atmosphere?.density;
  const airDensity =
    typeof rawDensity === 'number' && Number.isFinite(rawDensity)
      ? Math.max(0, Math.min(4, rawDensity))
      : 1;
  const safeAirDensity = airDensity <= CYLINDER_RESONANCE_VACUUM_DENSITY ? 0 : airDensity;
  const inOptionBWindow = isPoseInOptionBWindow(spec, input.pos);
  const altitudeM = Number.isFinite(input.altitudeM) ? Math.max(0, input.altitudeM) : 2;

  return {
    ends,
    radiusM,
    gravityG,
    bands,
    sNorm,
    inOptionBWindow,
    altitudeM,
    airDensity: safeAirDensity,
    wrecked: spec?.condition === 'wrecked',
    gain: Number.isFinite(input.gain) ? Math.max(0, Math.min(2, input.gain)) : 0,
    reducedMotion: Boolean(input.reducedMotion),
    monoAudio: Boolean(input.monoAudio),
    seed: ringSpecSeedUint32(spec, 0x3c6e_f372),
  };
}

/** Resolves live `AudioDirectorCylinderStatus` from a `CylinderResonanceSample` and active flag. */
export function resolveAudioDirectorCylinderStatus(
  active: boolean,
  sample: Readonly<CylinderResonanceSample>,
  precomputed?: Readonly<CylinderResonanceTargets> | null,
): AudioDirectorCylinderStatus {
  const t = precomputed ?? computeCylinderResonanceTargets(sample);
  return {
    active,
    coriolisBed: t.coriolisBed,
    coriolisBaseHz: t.coriolisBaseHz,
    landDampTone: t.landDampTone,
    windowShimmer: t.windowShimmer,
    axialCavernAir: t.axialCavernAir,
    inOptionBWindow: t.inOptionBWindow,
    axialRatio: t.axialRatio,
    airDensity: sample.airDensity,
  };
}

export interface BuildVolcanicGeothermalInput {
  readonly spec: RingSpec | null | undefined;
  readonly pos: RingPos | null | undefined;
  readonly altitudeM: number;
  readonly groundH: number;
  readonly windIntensity: number;
  readonly stormIntensity: number;
  readonly gain: number;
  readonly reducedMotion: boolean;
  readonly monoAudio: boolean;
}

/**
 * Maps live RingSpec, generator ID (`volcanic-caldera-v1` caldera-rich, `basalt-columns-v1` &
 * `canyon-rift-v1` selective fissure vents, all other non-volcanic generators cleanly silent),
 * altitude/ground height, wind/storm energy, Option B even/odd window suppression, vacuum/wrecked
 * silence, and a11y mix into a `VolcanicGeothermalSample`.
 */
export function buildVolcanicGeothermalSample(
  input: BuildVolcanicGeothermalInput,
): VolcanicGeothermalSample {
  const spec = input.spec;
  const rawGen = (spec as { generator?: unknown } | null | undefined)?.generator;
  const generatorId = typeof rawGen === 'string' && rawGen.length > 0 ? rawGen : 'ring-v1';
  const altitudeM = Number.isFinite(input.altitudeM) ? input.altitudeM : 12;
  const groundH = Number.isFinite(input.groundH) ? input.groundH : 10;
  const rawDensity = spec?.atmosphere?.density;
  const airDensity =
    typeof rawDensity === 'number' && Number.isFinite(rawDensity)
      ? Math.max(0, Math.min(4, rawDensity))
      : 1;
  const safeAirDensity = airDensity <= VOLCANIC_GEOTHERMAL_VACUUM_DENSITY ? 0 : airDensity;
  const ends: 'rim' | 'caps' = spec?.ends === 'caps' ? 'caps' : 'rim';
  const bands =
    typeof spec?.bands === 'number' && Number.isFinite(spec.bands) && spec.bands >= 0
      ? Math.min(24, Math.floor(spec.bands))
      : 0;
  const circ =
    typeof spec?.circumferenceM === 'number' &&
    Number.isFinite(spec.circumferenceM) &&
    spec.circumferenceM > 0
      ? spec.circumferenceM
      : 0;
  const rawS = input.pos ? absS(input.pos) : 0;
  const sNorm = circ > 0 && Number.isFinite(rawS) ? (((rawS % circ) + circ) % circ) / circ : 0;
  const inOptionBWindow = isPoseInOptionBWindow(spec, input.pos);
  const wrecked = spec?.condition === 'wrecked';
  const oceanFraction =
    typeof spec?.oceanFraction === 'number' && Number.isFinite(spec.oceanFraction)
      ? clamp01(spec.oceanFraction)
      : 0.4;
  const submerged =
    safeAirDensity > 0 &&
    !inOptionBWindow &&
    oceanFraction > 0.02 &&
    altitudeM < WATER_ACOUSTICS_SUBMERGED_ALT_M;

  const wind = clamp01(input.windIntensity);
  const storm = clamp01(input.stormIntensity);
  let ventProximity = 0;
  let springProximity = 0;
  let calderaActivity = 0;
  if (safeAirDensity > 0 && !wrecked && !inOptionBWindow && !submerged) {
    if (generatorId === 'volcanic-caldera-v1') {
      ventProximity = clamp01(0.72 + 0.16 * wind + 0.12 * storm);
      springProximity = groundH <= 90 ? 0.64 : 0.25;
      calderaActivity = clamp01(0.75 + 0.15 * storm);
    } else if (generatorId === 'basalt-columns-v1' || generatorId === 'canyon-rift-v1') {
      ventProximity = clamp01(0.42 + 0.12 * wind);
      springProximity = groundH <= 60 ? 0.35 : 0.1;
      calderaActivity = 0.38;
    }
  }

  return {
    generatorId,
    altitudeM,
    groundH,
    submerged,
    oceanFraction,
    ventProximity,
    springProximity,
    calderaActivity,
    airDensity: safeAirDensity,
    ends,
    bands,
    sNorm,
    inOptionBWindow,
    wrecked,
    gain: Number.isFinite(input.gain) ? Math.max(0, Math.min(2, input.gain)) : 0,
    reducedMotion: Boolean(input.reducedMotion),
    monoAudio: Boolean(input.monoAudio),
    seed: ringSpecSeedUint32(spec, 0x7a1c_e04d),
  };
}

/** Resolves live `AudioDirectorVolcanicStatus` from a `VolcanicGeothermalSample` and active flag. */
export function resolveAudioDirectorVolcanicStatus(
  active: boolean,
  sample: Readonly<VolcanicGeothermalSample>,
  precomputed?: Readonly<VolcanicGeothermalTargets> | null,
): AudioDirectorVolcanicStatus {
  const t = precomputed ?? computeVolcanicGeothermalTargets(sample);
  return {
    active,
    biomeMode: t.biomeMode,
    fumaroleSteam: t.fumaroleSteam,
    springBubbles: t.springBubbles,
    calderaTremor: t.calderaTremor,
    inOptionBWindow: t.inOptionBWindow,
    airDensity: sample.airDensity,
  };
}

export interface BuildAlpineGlacierInput {
  readonly spec: RingSpec | null | undefined;
  readonly pos: RingPos | null | undefined;
  readonly altitudeM: number;
  readonly groundH: number;
  readonly windSpeedMps: number;
  readonly daylight: number;
  readonly gain: number;
  readonly reducedMotion: boolean;
  readonly monoAudio: boolean;
}

/**
 * Maps live RingSpec, pluggable generator (`glacial-icecap-v1`, `alpine-fjord-v1`,
 * `glacial-lagoons-v1` glacial-rich; high alpine peaks >= 240 m selective; arid/volcanic/coral
 * generators strictly silent), wind/daylight, Option B even/odd window suppression, vacuum/wrecked
 * silence, and a11y mix into an `AlpineGlacierSample`.
 */
export function buildAlpineGlacierSample(input: BuildAlpineGlacierInput): AlpineGlacierSample {
  const spec = input.spec;
  const rawGen = (spec as { generator?: unknown } | null | undefined)?.generator;
  const sourceGen = typeof rawGen === 'string' && rawGen.length > 0 ? rawGen : 'ring-v1';
  // Map proglacial lagoons (`glacial-lagoons-v1`) onto glacial-rich fjord mode and badlands
  // (`badlands-hoodoos-v1`) onto arid inactive mode without mutating `@arcward/audio`.
  const generatorId =
    sourceGen === 'glacial-lagoons-v1'
      ? 'alpine-fjord-v1'
      : sourceGen === 'badlands-hoodoos-v1'
        ? 'mesa-buttes-v1'
        : sourceGen;
  const altitudeM = Number.isFinite(input.altitudeM) ? input.altitudeM : 12;
  const groundH = Number.isFinite(input.groundH) ? input.groundH : 10;
  const rawDensity = spec?.atmosphere?.density;
  const airDensity =
    typeof rawDensity === 'number' && Number.isFinite(rawDensity)
      ? Math.max(0, Math.min(4, rawDensity))
      : 1;
  const safeAirDensity = airDensity <= ALPINE_GLACIER_VACUUM_DENSITY ? 0 : airDensity;
  const ends: 'rim' | 'caps' = spec?.ends === 'caps' ? 'caps' : 'rim';
  const bands =
    typeof spec?.bands === 'number' && Number.isFinite(spec.bands) && spec.bands >= 0
      ? Math.min(24, Math.floor(spec.bands))
      : 0;
  const circ =
    typeof spec?.circumferenceM === 'number' &&
    Number.isFinite(spec.circumferenceM) &&
    spec.circumferenceM > 0
      ? spec.circumferenceM
      : 0;
  const rawS = input.pos ? absS(input.pos) : 0;
  const sNorm = circ > 0 && Number.isFinite(rawS) ? (((rawS % circ) + circ) % circ) / circ : 0;
  const inOptionBWindow = isPoseInOptionBWindow(spec, input.pos);
  const wrecked = spec?.condition === 'wrecked';
  const oceanFraction =
    typeof spec?.oceanFraction === 'number' && Number.isFinite(spec.oceanFraction)
      ? clamp01(spec.oceanFraction)
      : 0.4;
  const submerged =
    safeAirDensity > 0 &&
    !inOptionBWindow &&
    oceanFraction > 0.02 &&
    altitudeM < WATER_ACOUSTICS_SUBMERGED_ALT_M;

  let iceCoverage = 0;
  let calvingProximity = 0;
  if (safeAirDensity > 0 && !wrecked && !inOptionBWindow && !submerged) {
    if (sourceGen === 'glacial-icecap-v1') {
      iceCoverage = 0.92;
      calvingProximity = 0.72;
    } else if (sourceGen === 'glacial-lagoons-v1') {
      iceCoverage = 0.88;
      calvingProximity = 0.92;
    } else if (sourceGen === 'alpine-fjord-v1') {
      iceCoverage = 0.85;
      calvingProximity = 0.86;
    } else {
      const peakElev = Math.max(groundH, altitudeM * 0.85);
      iceCoverage = clamp01((peakElev - 220) / 380);
      calvingProximity = iceCoverage * 0.3;
    }
  }

  return {
    generatorId,
    altitudeM,
    groundH,
    windSpeedMps: Number.isFinite(input.windSpeedMps)
      ? Math.max(0, Math.min(60, input.windSpeedMps))
      : 0,
    iceCoverage,
    calvingProximity,
    daylight: clamp01(input.daylight),
    airDensity: safeAirDensity,
    ends,
    bands,
    sNorm,
    inOptionBWindow,
    submerged,
    wrecked,
    gain: Number.isFinite(input.gain) ? Math.max(0, Math.min(2, input.gain)) : 0,
    reducedMotion: Boolean(input.reducedMotion),
    monoAudio: Boolean(input.monoAudio),
    seed: ringSpecSeedUint32(spec, 0x5f37_59df),
  };
}

/** Resolves live `AudioDirectorGlacierStatus` from an `AlpineGlacierSample` and active flag. */
export function resolveAudioDirectorGlacierStatus(
  active: boolean,
  sample: Readonly<AlpineGlacierSample>,
  precomputed?: Readonly<AlpineGlacierTargets> | null,
): AudioDirectorGlacierStatus {
  const t = precomputed ?? computeAlpineGlacierTargets(sample);
  return {
    active,
    biomeMode: t.biomeMode,
    subIceCreak: t.subIceCreak,
    calvingRate: t.calvingRate,
    spindriftHiss: t.spindriftHiss,
    meltRivulet: t.meltRivulet,
    inOptionBWindow: t.inOptionBWindow,
    airDensity: sample.airDensity,
  };
}

export interface BuildDesertCanyonInput {
  readonly spec: RingSpec | null | undefined;
  readonly pos: RingPos | null | undefined;
  readonly altitudeM: number;
  readonly groundH: number;
  readonly windSpeedMps: number;
  readonly daylight: number;
  readonly gain: number;
  readonly reducedMotion: boolean;
  readonly monoAudio: boolean;
}

/**
 * Maps live RingSpec, pluggable arid generator (`desert-dunes-v1` dune-rich, `canyon-rift-v1`/
 * `mesa-buttes-v1`/`badlands-hoodoos-v1` canyon-rich, `salt-flats-v1` salar-rich, all non-arid
 * generators strictly silent), wind/daylight, Option B even/odd window suppression, vacuum/wrecked
 * silence, and a11y mix into a `DesertCanyonSample`.
 */
export function buildDesertCanyonSample(input: BuildDesertCanyonInput): DesertCanyonSample {
  const spec = input.spec;
  const rawGen = (spec as { generator?: unknown } | null | undefined)?.generator;
  const generatorId = typeof rawGen === 'string' && rawGen.length > 0 ? rawGen : 'ring-v1';
  const altitudeM = Number.isFinite(input.altitudeM) ? input.altitudeM : 12;
  const groundH = Number.isFinite(input.groundH) ? input.groundH : 10;
  const rawDensity = spec?.atmosphere?.density;
  const airDensity =
    typeof rawDensity === 'number' && Number.isFinite(rawDensity)
      ? Math.max(0, Math.min(4, rawDensity))
      : 1;
  const safeAirDensity = airDensity <= DESERT_CANYON_VACUUM_DENSITY ? 0 : airDensity;
  const ends: 'rim' | 'caps' = spec?.ends === 'caps' ? 'caps' : 'rim';
  const bands =
    typeof spec?.bands === 'number' && Number.isFinite(spec.bands) && spec.bands >= 0
      ? Math.min(24, Math.floor(spec.bands))
      : 0;
  const circ =
    typeof spec?.circumferenceM === 'number' &&
    Number.isFinite(spec.circumferenceM) &&
    spec.circumferenceM > 0
      ? spec.circumferenceM
      : 0;
  const rawS = input.pos ? absS(input.pos) : 0;
  const sNorm = circ > 0 && Number.isFinite(rawS) ? (((rawS % circ) + circ) % circ) / circ : 0;
  const inOptionBWindow = isPoseInOptionBWindow(spec, input.pos);
  const wrecked = spec?.condition === 'wrecked';
  const oceanFraction =
    typeof spec?.oceanFraction === 'number' && Number.isFinite(spec.oceanFraction)
      ? clamp01(spec.oceanFraction)
      : 0.4;
  const submerged =
    safeAirDensity > 0 &&
    !inOptionBWindow &&
    oceanFraction > 0.02 &&
    altitudeM < WATER_ACOUSTICS_SUBMERGED_ALT_M;

  let duneProximity = 0;
  let slotEnclosure = 0;
  if (safeAirDensity > 0 && !wrecked && !inOptionBWindow && !submerged) {
    if (generatorId === 'desert-dunes-v1') {
      duneProximity = 0.88;
      slotEnclosure = 0.25;
    } else if (generatorId === 'canyon-rift-v1' || generatorId === 'badlands-hoodoos-v1') {
      duneProximity = 0.22;
      slotEnclosure = 0.78;
    } else if (generatorId === 'mesa-buttes-v1') {
      duneProximity = 0.28;
      slotEnclosure = 0.62;
    } else if (generatorId === 'salt-flats-v1') {
      duneProximity = 0.1;
      slotEnclosure = 0.18;
    }
  }

  return {
    generatorId,
    altitudeM,
    groundH,
    windSpeedMps: Number.isFinite(input.windSpeedMps)
      ? Math.max(0, Math.min(60, input.windSpeedMps))
      : 0,
    sunIntensity: clamp01(input.daylight),
    duneProximity,
    slotEnclosure,
    submerged,
    airDensity: safeAirDensity,
    ends,
    bands,
    sNorm,
    inOptionBWindow,
    wrecked,
    gain: Number.isFinite(input.gain) ? Math.max(0, Math.min(2, input.gain)) : 0,
    reducedMotion: Boolean(input.reducedMotion),
    monoAudio: Boolean(input.monoAudio),
    seed: ringSpecSeedUint32(spec, 0x5a17_d04e),
  };
}

/** Resolves live `AudioDirectorDesertStatus` from a `DesertCanyonSample` and active flag. */
export function resolveAudioDirectorDesertStatus(
  active: boolean,
  sample: Readonly<DesertCanyonSample>,
  precomputed?: Readonly<DesertCanyonTargets> | null,
): AudioDirectorDesertStatus {
  const t = precomputed ?? computeDesertCanyonTargets(sample);
  return {
    active,
    biomeMode: t.biomeMode,
    singingDune: t.singingDune,
    canyonWhistle: t.canyonWhistle,
    saltCrackle: t.saltCrackle,
    sandSaltation: t.sandSaltation,
    inOptionBWindow: t.inOptionBWindow,
    airDensity: sample.airDensity,
  };
}

export interface BuildShelterHearthInput {
  readonly spec: RingSpec | null | undefined;
  readonly pos: RingPos | null | undefined;
  readonly altitudeM: number;
  readonly enclosure: number;
  readonly hearthLit: boolean;
  readonly hearthWarmth: number;
  readonly material: ShelterMaterialKind;
  readonly beaconLit: boolean;
  readonly pressurized: boolean;
  readonly exteriorWindMps: number;
  readonly exteriorRain: number;
  readonly gain: number;
  readonly reducedMotion: boolean;
  readonly monoAudio: boolean;
}

/**
 * Maps live RingSpec, M5 building enclosure/hearth/material/beacon telemetry, exterior weather,
 * Option B glass-strip suppression, vacuum honesty (pressurized interior vs airless exterior),
 * and a11y mix into a `ShelterHearthSample`.
 */
export function buildShelterHearthSample(input: BuildShelterHearthInput): ShelterHearthSample {
  const spec = input.spec;
  const altitudeM = Number.isFinite(input.altitudeM) ? input.altitudeM : 12;
  const rawDensity = spec?.atmosphere?.density;
  const airDensity =
    typeof rawDensity === 'number' && Number.isFinite(rawDensity)
      ? Math.max(0, Math.min(4, rawDensity))
      : 1;
  const safeAirDensity = airDensity <= SHELTER_HEARTH_VACUUM_DENSITY ? 0 : airDensity;
  const ends: 'rim' | 'caps' = spec?.ends === 'caps' ? 'caps' : 'rim';
  const bands =
    typeof spec?.bands === 'number' && Number.isFinite(spec.bands) && spec.bands >= 0
      ? Math.min(24, Math.floor(spec.bands))
      : 0;
  const circ =
    typeof spec?.circumferenceM === 'number' &&
    Number.isFinite(spec.circumferenceM) &&
    spec.circumferenceM > 0
      ? spec.circumferenceM
      : 0;
  const rawS = input.pos ? absS(input.pos) : 0;
  const sNorm = circ > 0 && Number.isFinite(rawS) ? (((rawS % circ) + circ) % circ) / circ : 0;
  const inOptionBWindow = isPoseInOptionBWindow(spec, input.pos);
  const wrecked = spec?.condition === 'wrecked';
  const oceanFraction =
    typeof spec?.oceanFraction === 'number' && Number.isFinite(spec.oceanFraction)
      ? clamp01(spec.oceanFraction)
      : 0.4;
  const submerged =
    safeAirDensity > 0 &&
    !inOptionBWindow &&
    oceanFraction > 0.02 &&
    altitudeM < WATER_ACOUSTICS_SUBMERGED_ALT_M;

  return {
    enclosure: clamp01(input.enclosure),
    hearthLit: Boolean(input.hearthLit),
    hearthWarmth: clamp01(input.hearthWarmth),
    exteriorWindMps: Number.isFinite(input.exteriorWindMps)
      ? Math.max(0, Math.min(60, input.exteriorWindMps))
      : 0,
    exteriorRain: clamp01(input.exteriorRain),
    material: isShelterMaterialKind(input.material) ? input.material : 'timber',
    beaconLit: Boolean(input.beaconLit),
    pressurized: Boolean(input.pressurized),
    airDensity: safeAirDensity,
    ends,
    bands,
    sNorm,
    inOptionBWindow,
    submerged,
    wrecked,
    gain: Number.isFinite(input.gain) ? Math.max(0, Math.min(2, input.gain)) : 0,
    reducedMotion: Boolean(input.reducedMotion),
    monoAudio: Boolean(input.monoAudio),
    seed: ringSpecSeedUint32(spec, 0x7e4a_9c13),
  };
}

/** Resolves live `AudioDirectorShelterStatus` from a `ShelterHearthSample` and active flag. */
export function resolveAudioDirectorShelterStatus(
  active: boolean,
  sample: Readonly<ShelterHearthSample>,
  precomputed?: Readonly<ShelterHearthTargets> | null,
): AudioDirectorShelterStatus {
  const t = precomputed ?? computeShelterHearthTargets(sample);
  return {
    active,
    enclosure: sample.enclosure,
    hearthLit: sample.hearthLit,
    hearthWarmth: sample.hearthWarmth,
    material: sample.material,
    beaconLit: sample.beaconLit,
    pressurized: sample.pressurized,
    emberBed: t.emberBed,
    muffledStorm: t.muffledStorm,
    stormCutoffHz: t.stormCutoffHz,
    structureCreak: t.structureCreak,
    beaconResonance: t.beaconResonance,
    inOptionBWindow: t.inOptionBWindow,
    airDensity: sample.airDensity,
  };
}

export interface BuildBuildersGateInput {
  readonly spec: RingSpec | null | undefined;
  readonly altitudeM: number;
  readonly phase?: BuildersGatePhase | null;
  readonly craftMounted?: boolean;
  readonly craftRegime?: string | null;
  readonly craftSpeedMps?: number;
  readonly craftAirDensity?: number | null;
  readonly rcsAuthority?: number;
  readonly orbitalHandoffReady?: boolean;
  readonly cabinPressurized?: boolean;
  readonly gateProximity?: number;
  readonly gatePan?: number;
  readonly railCharge?: number;
  readonly orbitalHush?: number;
  readonly gain: number;
  readonly reducedMotion: boolean;
  readonly monoAudio: boolean;
}

/**
 * Maps live RingSpec, altitude, and M6 craft-flight-envelope / system-space telemetry into a
 * `BuildersGateSample` (enforcing strict exterior EVA vacuum silence vs pressurized orbital cabin
 * conduction).
 */
export function buildBuildersGateSample(input: BuildBuildersGateInput): BuildersGateSample {
  const spec = input.spec;
  const altitudeM = Number.isFinite(input.altitudeM) ? input.altitudeM : 0;
  const rawSpecDensity = spec?.atmosphere?.density;
  const specDensity =
    typeof rawSpecDensity === 'number' && Number.isFinite(rawSpecDensity)
      ? Math.max(0, Math.min(4, rawSpecDensity))
      : 1;
  const rawAirDensity =
    typeof input.craftAirDensity === 'number' && Number.isFinite(input.craftAirDensity)
      ? Math.max(0, Math.min(4, input.craftAirDensity))
      : specDensity <= BUILDERS_GATE_VACUUM_DENSITY || altitudeM >= 28_000
        ? 0
        : specDensity;
  const safeAirDensity = rawAirDensity <= BUILDERS_GATE_VACUUM_DENSITY ? 0 : rawAirDensity;

  const gateProximity = clamp01(input.gateProximity ?? 0);
  const gatePan =
    typeof input.gatePan === 'number' && Number.isFinite(input.gatePan)
      ? Math.max(-1, Math.min(1, input.gatePan))
      : 0;
  const railCharge = clamp01(input.railCharge ?? 0);
  const rcsAuthority = clamp01(input.rcsAuthority ?? 0);
  const craftSpeedMps =
    typeof input.craftSpeedMps === 'number' && Number.isFinite(input.craftSpeedMps)
      ? Math.max(0, input.craftSpeedMps)
      : 0;
  const speedFactor = clamp01(craftSpeedMps / 800);
  const craftMounted = Boolean(input.craftMounted);
  const regime = typeof input.craftRegime === 'string' ? input.craftRegime : '';
  const orbitalHandoffReady = Boolean(input.orbitalHandoffReady);

  let phase: BuildersGatePhase;
  if (isBuildersGatePhase(input.phase) && input.phase !== 'on-ring') {
    phase = input.phase;
  } else if (
    orbitalHandoffReady ||
    regime === 'orbital-handoff' ||
    (craftMounted && (regime === 'exosphere-rcs' || altitudeM >= 20_000))
  ) {
    phase = 'orbital';
  } else if (
    railCharge > 0.15 ||
    (craftMounted && regime === 'stratosphere-blend' && craftSpeedMps >= 120)
  ) {
    phase = 'launching';
  } else if (gateProximity > 0.08) {
    phase = 'rim-port';
  } else {
    phase = 'on-ring';
  }

  const cabinPressurized = Boolean(input.cabinPressurized || craftMounted);
  const derivedHush =
    phase === 'orbital' || phase === 'gate-transit'
      ? Math.max(0.65, rcsAuthority)
      : rcsAuthority * 0.5;
  const orbitalHush = clamp01(Math.max(input.orbitalHush ?? 0, derivedHush));

  return {
    phase,
    cabinPressurized,
    airDensity: safeAirDensity,
    gateProximity,
    gatePan,
    railCharge,
    speedFactor,
    orbitalHush,
    gain: Number.isFinite(input.gain) ? Math.max(0, Math.min(2, input.gain)) : 0,
    reducedMotion: Boolean(input.reducedMotion),
    monoAudio: Boolean(input.monoAudio),
    seed: ringSpecSeedUint32(spec, 0x6b1d_4e29),
  };
}

/** Resolves live `AudioDirectorBuildersGateStatus` from a `BuildersGateSample` and active flag. */
export function resolveAudioDirectorBuildersGateStatus(
  active: boolean,
  sample: Readonly<BuildersGateSample>,
  precomputed?: Readonly<BuildersGateTargets> | null,
): AudioDirectorBuildersGateStatus {
  const t = precomputed ?? computeBuildersGateTargets(sample);
  return {
    active,
    phase: sample.phase,
    cabinPressurized: sample.cabinPressurized,
    airDensity: sample.airDensity,
    gateProximity: sample.gateProximity,
    railCharge: sample.railCharge,
    speedFactor: sample.speedFactor,
    orbitalHush: sample.orbitalHush,
    gateChoir: t.gateChoir,
    orbitalCabinHush: t.orbitalCabinHush,
    railResonance: t.railResonance,
    railHz: t.railHz,
    exteriorVacuumSilent: t.exteriorVacuumSilent,
  };
}

export interface BuildTransitMaglevInput {
  readonly spec: RingSpec | null | undefined;
  readonly lineMode?: TransitMaglevLineMode | null;
  readonly speedMps?: number;
  readonly braking?: number;
  readonly bulkheadSpacingM?: number;
  readonly cabinPressurized?: boolean;
  readonly pan?: number;
  readonly gain: number;
  readonly reducedMotion: boolean;
  readonly monoAudio: boolean;
}

/**
 * Maps live RingSpec & M4 `arcward:transit-ride` telemetry into a `TransitMaglevSample`
 * (enforcing pressurized interior conduction in vacuum with exact `0` exterior rim wind shear).
 */
export function buildTransitMaglevSample(input: BuildTransitMaglevInput): TransitMaglevSample {
  const spec = input.spec;
  const rawDensity = spec?.atmosphere?.density;
  const specDensity =
    typeof rawDensity === 'number' && Number.isFinite(rawDensity)
      ? Math.max(0, Math.min(4, rawDensity))
      : 1;
  const safeAirDensity = specDensity <= TRANSIT_MAGLEV_VACUUM_DENSITY ? 0 : specDensity;

  return {
    lineMode: isTransitMaglevLineMode(input.lineMode) ? input.lineMode : 'under-floor-tube',
    speedMps:
      typeof input.speedMps === 'number' && Number.isFinite(input.speedMps)
        ? Math.max(0, Math.min(2_000, input.speedMps))
        : 0,
    braking: clamp01(input.braking ?? 0),
    bulkheadSpacingM:
      typeof input.bulkheadSpacingM === 'number' && Number.isFinite(input.bulkheadSpacingM)
        ? Math.max(20, Math.min(1_000, input.bulkheadSpacingM))
        : 120,
    cabinPressurized: input.cabinPressurized !== undefined ? Boolean(input.cabinPressurized) : true,
    airDensity: safeAirDensity,
    pan:
      typeof input.pan === 'number' && Number.isFinite(input.pan)
        ? Math.max(-1, Math.min(1, input.pan))
        : 0,
    gain: Number.isFinite(input.gain) ? Math.max(0, Math.min(2, input.gain)) : 0,
    reducedMotion: Boolean(input.reducedMotion),
    monoAudio: Boolean(input.monoAudio),
    seed: ringSpecSeedUint32(spec, 0x4d61_6734),
  };
}

/** Resolves live `AudioDirectorMaglevStatus` from a `TransitMaglevSample` and active flag. */
export function resolveAudioDirectorMaglevStatus(
  active: boolean,
  sample: Readonly<TransitMaglevSample>,
  precomputed?: Readonly<TransitMaglevTargets> | null,
): AudioDirectorMaglevStatus {
  const t = precomputed ?? computeTransitMaglevTargets(sample);
  return {
    active,
    lineMode: sample.lineMode,
    speedMps: sample.speedMps,
    braking: sample.braking,
    cabinPressurized: sample.cabinPressurized,
    airDensity: sample.airDensity,
    coilHum: t.coilHum,
    coilHz: t.coilHz,
    tubeWhoosh: t.tubeWhoosh,
    rimWindShear: t.rimWindShear,
    bulkheadRateHz: t.bulkheadRateHz,
    brakeWhine: t.brakeWhine,
  };
}

export interface BuildSoaringWindSampleInput {
  readonly spec: RingSpec | null | undefined;
  readonly airborne: boolean;
  readonly airspeedMps: number;
  readonly altitudeM: number;
  readonly craftAirDensity?: number | null;
  readonly verticalSpeedMps?: number;
  readonly daylight?: number;
  readonly stormIntensity?: number;
  readonly explicitThermalLift?: number | null;
  readonly explicitCloudMoisture?: number | null;
  readonly bankRad?: number;
  readonly gain: number;
  readonly reducedMotion: boolean;
  readonly monoAudio: boolean;
}

/**
 * Maps live RingSpec, craft flight envelope, altitude, weather humidity & a11y mix into a
 * vacuum-honest `SoaringWindSample` (strictly `0` on airless rings, above `32 km` exosphere,
 * or while grounded on foot).
 */
export function buildSoaringWindSample(input: BuildSoaringWindSampleInput): SoaringWindSample {
  const spec = input.spec;
  const rawSpecDensity = spec?.atmosphere?.density;
  const specAirDensity =
    typeof rawSpecDensity === 'number' && Number.isFinite(rawSpecDensity)
      ? Math.max(0, Math.min(4, rawSpecDensity))
      : 1;
  const craftDensity =
    typeof input.craftAirDensity === 'number' && Number.isFinite(input.craftAirDensity)
      ? Math.max(0, Math.min(4, input.craftAirDensity))
      : specAirDensity;
  const airDensity =
    specAirDensity <= SOARING_WIND_VACUUM_DENSITY ? 0 : Math.min(specAirDensity, craftDensity);
  const altitudeM =
    typeof input.altitudeM === 'number' && Number.isFinite(input.altitudeM)
      ? Math.max(0, Math.min(60_000, input.altitudeM))
      : 0;
  const airborne = Boolean(input.airborne);
  const airspeedMps =
    airborne && typeof input.airspeedMps === 'number' && Number.isFinite(input.airspeedMps)
      ? Math.max(0, Math.min(600, input.airspeedMps))
      : 0;

  let thermalLift = 0;
  if (airborne && airDensity > SOARING_WIND_VACUUM_DENSITY) {
    if (
      typeof input.explicitThermalLift === 'number' &&
      Number.isFinite(input.explicitThermalLift)
    ) {
      thermalLift = clamp01(input.explicitThermalLift);
    } else {
      const climb =
        typeof input.verticalSpeedMps === 'number' && Number.isFinite(input.verticalSpeedMps)
          ? Math.max(0, input.verticalSpeedMps - 1.2) / 14
          : 0;
      const sunFactor =
        typeof input.daylight === 'number' && Number.isFinite(input.daylight)
          ? 0.35 + 0.65 * clamp01(input.daylight)
          : 0.7;
      thermalLift = clamp01(climb * sunFactor);
    }
  }

  let cloudMoisture = 0;
  if (airborne && airDensity > SOARING_WIND_VACUUM_DENSITY) {
    if (
      typeof input.explicitCloudMoisture === 'number' &&
      Number.isFinite(input.explicitCloudMoisture)
    ) {
      cloudMoisture = clamp01(input.explicitCloudMoisture);
    } else if (altitudeM >= 750 && altitudeM <= 4_800) {
      const bandWeight =
        altitudeM < 1_400
          ? (altitudeM - 750) / 650
          : altitudeM > 3_800
            ? (4_800 - altitudeM) / 1_000
            : 1;
      const humid =
        typeof input.stormIntensity === 'number' && Number.isFinite(input.stormIntensity)
          ? 0.25 + 0.75 * clamp01(input.stormIntensity)
          : 0.3;
      cloudMoisture = clamp01(bandWeight * humid);
    }
  }

  const bankRad =
    airborne && typeof input.bankRad === 'number' && Number.isFinite(input.bankRad)
      ? Math.max(-1.4, Math.min(1.4, input.bankRad))
      : 0;

  return {
    airspeedMps,
    altitudeM,
    airDensity,
    thermalLift,
    cloudMoisture,
    bankRad,
    gain: Number.isFinite(input.gain) ? Math.max(0, Math.min(2, input.gain)) : 0,
    reducedMotion: Boolean(input.reducedMotion),
    monoAudio: Boolean(input.monoAudio),
    seed: ringSpecSeedUint32(spec, 0x5c2b_7a19),
  };
}

/** Resolves live `AudioDirectorSoaringWindStatus` from a `SoaringWindSample` and active flag. */
export function resolveAudioDirectorSoaringWindStatus(
  active: boolean,
  sample: Readonly<SoaringWindSample>,
  precomputed?: Readonly<SoaringWindTargets> | null,
): AudioDirectorSoaringWindStatus {
  const t = precomputed ?? computeSoaringWindTargets(sample);
  return {
    active,
    airspeedMps: sample.airspeedMps,
    altitudeM: sample.altitudeM,
    airDensity: sample.airDensity,
    effectiveDensity: t.effectiveDensity,
    vacuumSilent: t.vacuumSilent,
    thermalLift: sample.thermalLift,
    cloudMoisture: sample.cloudMoisture,
    bankRad: sample.bankRad,
    wingWhistle: t.wingWhistle,
    wingWhistleHz: t.wingWhistleHz,
    thermalSwell: t.thermalSwell,
    cloudFlutter: t.cloudFlutter,
  };
}

/** Normalizes live web digging stratum tokens (`'builder-alloy'` -> `'builderAlloy'`) into `ExcavationStratum`. */
export function normalizeDigStratum(raw: unknown): ExcavationStratum {
  if (isExcavationStratum(raw)) return raw;
  if (typeof raw === 'string') {
    const token = raw.trim().toLowerCase();
    if (token === 'builder-alloy' || token === 'builderalloy' || token === 'alloy') {
      return 'builderAlloy';
    }
    if (token === 'basalt') return 'basalt';
    if (token === 'calcite') return 'calcite';
  }
  return 'soil';
}

export interface BuildExcavationBedSampleInput {
  readonly spec: RingSpec | null | undefined;
  readonly stratum: unknown;
  readonly digIntensity: number;
  readonly depthM: number;
  readonly pan?: number;
  readonly gain: number;
  readonly reducedMotion: boolean;
  readonly monoAudio: boolean;
}

/**
 * Maps live RingSpec, excavation stratum, depth & a11y mix into a vacuum-honest
 * `ExcavationBedSample` (muting airborne dust scatter in vacuum while preserving
 * attenuated solid-conducted tool vibration when actively excavating).
 */
export function buildExcavationBedSample(
  input: BuildExcavationBedSampleInput,
): ExcavationBedSample {
  const spec = input.spec;
  const rawSpecDensity = spec?.atmosphere?.density;
  const specAirDensity =
    typeof rawSpecDensity === 'number' && Number.isFinite(rawSpecDensity)
      ? Math.max(0, Math.min(4, rawSpecDensity))
      : 1;
  const airDensity = specAirDensity <= EXCAVATION_BED_VACUUM_DENSITY ? 0 : specAirDensity;
  const digIntensity =
    typeof input.digIntensity === 'number' && Number.isFinite(input.digIntensity)
      ? clamp01(input.digIntensity)
      : 0;
  const depthM =
    typeof input.depthM === 'number' && Number.isFinite(input.depthM)
      ? Math.max(0, Math.min(200, input.depthM))
      : 0;
  const pan =
    typeof input.pan === 'number' && Number.isFinite(input.pan)
      ? Math.max(-1, Math.min(1, input.pan))
      : 0;

  return {
    stratum: normalizeDigStratum(input.stratum),
    digIntensity,
    depthM,
    airDensity,
    pan,
    gain: Number.isFinite(input.gain) ? Math.max(0, Math.min(2, input.gain)) : 0,
    reducedMotion: Boolean(input.reducedMotion),
    monoAudio: Boolean(input.monoAudio),
    seed: ringSpecSeedUint32(spec, 0x3e71_a4b5),
  };
}

/** Resolves live `AudioDirectorExcavationStatus` from an `ExcavationBedSample` and active flag. */
export function resolveAudioDirectorExcavationStatus(
  active: boolean,
  sample: Readonly<ExcavationBedSample>,
  precomputed?: Readonly<ExcavationBedTargets> | null,
): AudioDirectorExcavationStatus {
  const t = precomputed ?? computeExcavationBedTargets(sample);
  return {
    active,
    stratum: sample.stratum,
    digIntensity: sample.digIntensity,
    depthM: sample.depthM,
    airDensity: sample.airDensity,
    inVacuum: t.inVacuum,
    surfaceCrunch: t.surfaceCrunch,
    crunchHz: t.crunchHz,
    airborneDust: t.airborneDust,
    solidConduct: t.solidConduct,
    alloyShimmer: t.alloyShimmer,
  };
}

/**
 * Normalizes live `@arcward/worldgen` `CaveTheme` / `CaveKind` tokens and generator slugs
 * into `CaveAcousticTheme` (`'karst-cenote'`, `'root-hall'`, `'ember-tube'`, `'ice-grotto'`, `'metal-vault'`).
 */
export function normalizeCaveAcousticTheme(
  rawTheme: unknown,
  rawKind?: unknown,
  generatorId?: unknown,
): CaveAcousticTheme {
  if (rawKind === 'undercroft') return 'metal-vault';
  if (isCaveAcousticTheme(rawTheme)) return rawTheme;
  if (typeof rawTheme === 'string') {
    const token = rawTheme.trim().toLowerCase();
    if (token === 'undercroft' || token === 'metal-vault' || token === 'builders-undercroft') {
      return 'metal-vault';
    }
    if (token === 'ember-tube' || token === 'lava-tube') return 'ember-tube';
    if (token === 'ice-hollow' || token === 'ice-grotto' || token === 'glacier-cave') {
      return 'ice-grotto';
    }
    if (token === 'root-hall') return 'root-hall';
    if (token === 'sea-cave' || token === 'karst-cenote' || token === 'slot-cave') {
      return 'karst-cenote';
    }
  }
  if (typeof generatorId === 'string') {
    const gen = generatorId.trim().toLowerCase();
    if (
      gen === 'volcanic-caldera-v1' ||
      gen === 'obsidian-steppes-v1' ||
      gen === 'redwood-calderas-v1'
    ) {
      return 'ember-tube';
    }
    if (
      gen === 'glacial-icecap-v1' ||
      gen === 'glacial-lagoons-v1' ||
      gen === 'alpine-fjord-v1' ||
      gen === 'fist-of-god-v1'
    ) {
      return 'ice-grotto';
    }
    if (gen === 'mangrove-deltas-v1' || gen === 'cloud-forest-v1' || gen === 'terraced-garden-v1') {
      return 'root-hall';
    }
    if (gen === 'oneill-habitat-v1' || gen === 'oneill-banded-v1') {
      return 'metal-vault';
    }
  }
  return 'karst-cenote';
}

export interface BuildCaveDripSampleInput {
  readonly spec: RingSpec | null | undefined;
  readonly pos: RingPos | null | undefined;
  readonly enclosure: number;
  readonly depthM: number;
  readonly wetness: number;
  readonly flooded?: boolean;
  readonly caveTheme?: unknown;
  readonly caveKind?: unknown;
  readonly gain: number;
  readonly reducedMotion: boolean;
  readonly monoAudio: boolean;
}

/**
 * Maps live RingSpec, pose, subterranean enclosure, depth, wetness & cave theme into an
 * Option-B-honest, vacuum-honest `CaveDripSample` (exact `0.0000` outdoors, over O'Neill Option B
 * glass bays, in airless vacuum, or on wrecked hulks).
 */
export function buildCaveDripSample(input: BuildCaveDripSampleInput): CaveDripSample {
  const spec = input.spec;
  const isWrecked = spec?.condition === 'wrecked';
  const rawSpecDensity = spec?.atmosphere?.density;
  const specAirDensity =
    typeof rawSpecDensity === 'number' && Number.isFinite(rawSpecDensity)
      ? Math.max(0, Math.min(4, rawSpecDensity))
      : 1;
  const airDensity = isWrecked || specAirDensity <= CAVE_DRIP_VACUUM_DENSITY ? 0 : specAirDensity;
  const inOptionBWindow = isPoseInOptionBWindow(spec, input.pos);
  const enclosure =
    typeof input.enclosure === 'number' && Number.isFinite(input.enclosure)
      ? clamp01(input.enclosure)
      : 0;
  const depthM =
    typeof input.depthM === 'number' && Number.isFinite(input.depthM)
      ? Math.max(0, Math.min(300, input.depthM))
      : 0;
  const baseWetness =
    typeof input.wetness === 'number' && Number.isFinite(input.wetness)
      ? clamp01(input.wetness)
      : 0.4;
  const wetness = input.flooded === true ? Math.max(baseWetness, 0.85) : baseWetness;
  const theme = normalizeCaveAcousticTheme(input.caveTheme, input.caveKind, spec?.generator);
  const undercroft =
    input.caveKind === 'undercroft' || input.caveTheme === 'undercroft' || theme === 'metal-vault'
      ? 1
      : clamp01((depthM - 60) / 140);

  return {
    theme,
    enclosure: inOptionBWindow || airDensity <= 0 ? 0 : enclosure,
    wetness,
    depthM,
    undercroft,
    airDensity,
    inOptionBWindow,
    gain: Number.isFinite(input.gain) ? Math.max(0, Math.min(2, input.gain)) : 0,
    reducedMotion: Boolean(input.reducedMotion),
    monoAudio: Boolean(input.monoAudio),
    seed: ringSpecSeedUint32(spec, 0x6c4a_2e91),
  };
}

/** Resolves live `AudioDirectorCaveDripStatus` from a `CaveDripSample` and active flag. */
export function resolveAudioDirectorCaveDripStatus(
  active: boolean,
  sample: Readonly<CaveDripSample>,
  precomputed?: Readonly<CaveDripTargets> | null,
): AudioDirectorCaveDripStatus {
  const t = precomputed ?? computeCaveDripTargets(sample);
  return {
    active,
    theme: sample.theme,
    enclosure: sample.enclosure,
    wetness: sample.wetness,
    depthM: sample.depthM,
    undercroft: sample.undercroft,
    airDensity: sample.airDensity,
    inOptionBWindow: sample.inOptionBWindow,
    vacuumSilent: t.vacuumSilent,
    cavernDraft: t.cavernDraft,
    dripRateHz: t.dripRateHz,
    undercroftHum: t.undercroftHum,
  };
}

export interface BuildAuroraChoirSampleInput {
  readonly spec: RingSpec | null | undefined;
  readonly pos: RingPos | null | undefined;
  readonly daylight: number;
  readonly eclipse: number;
  readonly altitudeM: number;
  readonly caveEnclosure?: number;
  readonly buildersGateProximity?: number;
  readonly buildersGatePhase?: BuildersGatePhase | null;
  readonly gain: number;
  readonly reducedMotion: boolean;
  readonly monoAudio: boolean;
}

/** Resolves magnetospheric aurora choir mode from live eclipse, Builders' Gate proximity, and world generator. */
export function resolveAuroraChoirMode(input: {
  readonly spec: Pick<RingSpec, 'generator'> | null | undefined;
  readonly eclipseDepth: number;
  readonly buildersGateProximity?: number;
  readonly buildersGatePhase?: BuildersGatePhase | null;
}): AuroraChoirMode {
  const eclipse = clamp01(input.eclipseDepth);
  if (eclipse >= 0.25) return 'eclipse-corona';
  const gateProx = clamp01(input.buildersGateProximity ?? 0);
  const phase = input.buildersGatePhase;
  if (
    gateProx >= 0.25 ||
    phase === 'launching' ||
    phase === 'orbital' ||
    phase === 'gate-transit' ||
    input.spec?.generator === 'orbital-ring-v1'
  ) {
    return 'relay-harmonic';
  }
  if (input.spec?.generator === 'bioluminescent-fjords-v1') {
    return 'fjord-phosphor';
  }
  return 'polar-curtain';
}

/**
 * Resolves total alternating strips (`bandPairs * 2`) for an O'Neill Option B cylinder
 * (`ends === 'caps'`), treating omitted `bands` on `oneill-banded-v1` (which `generate.ts`
 * omits at default) as `6` (3 land + 3 window) and odd `bands >= 2` as `bands * 2` total strips.
 */
function resolveOptionBStripCount(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): number {
  if (spec?.ends !== 'caps') return 0;
  const raw = spec.bands === undefined && spec.generator === 'oneill-banded-v1' ? 6 : spec.bands;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 2) return 0;
  const n = Math.floor(raw);
  return n % 2 === 0 ? n : n * 2;
}

function isPoseInOptionBSkylightWindow(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'circumferenceM' | 'generator'> | null | undefined,
  pos: RingPos | null | undefined,
): boolean {
  if (!spec || !pos) return false;
  const stripCount = resolveOptionBStripCount(spec);
  if (stripCount < 2) return false;
  return isPoseInOptionBWindow(
    { ends: 'caps', bands: stripCount, circumferenceM: spec.circumferenceM },
    pos,
  );
}

/**
 * Maps live RingSpec, pose, daylight/eclipse light sample, altitude, subterranean occlusion, and
 * Builders' Gate telemetry into an Option-B-skylight-honest, vacuum-honest `AuroraChoirSample`
 * (brightens skyward harmonic transmission under O'Neill Option B glass bays; exact `0.0000`
 * silence in vacuum, on wrecked hulks, or during serene midday).
 */
export function buildAuroraChoirSample(input: BuildAuroraChoirSampleInput): AuroraChoirSample {
  const spec = input.spec;
  const wrecked = spec?.condition === 'wrecked';
  const rawSpecDensity = spec?.atmosphere?.density;
  const specAirDensity =
    typeof rawSpecDensity === 'number' && Number.isFinite(rawSpecDensity)
      ? Math.max(0, Math.min(4, rawSpecDensity))
      : 1;
  const airDensity = wrecked || specAirDensity <= AURORA_CHOIR_VACUUM_DENSITY ? 0 : specAirDensity;
  const inOptionBWindow = isPoseInOptionBSkylightWindow(spec, input.pos);
  const daylight = clamp01(input.daylight);
  const nightFactor = clamp01(1 - daylight);
  const eclipseDepth = clamp01(input.eclipse);
  const altitudeM =
    typeof input.altitudeM === 'number' && Number.isFinite(input.altitudeM)
      ? Math.max(0, Math.min(30_000, input.altitudeM))
      : 0;
  const caveOcclusion = clamp01(input.caveEnclosure ?? 0);
  const gateProx = clamp01(input.buildersGateProximity ?? 0);
  const mode = resolveAuroraChoirMode({
    spec,
    eclipseDepth,
    buildersGateProximity: gateProx,
    buildersGatePhase: input.buildersGatePhase,
  });

  const halfW =
    typeof spec?.widthM === 'number' && Number.isFinite(spec.widthM) && spec.widthM > 0
      ? spec.widthM * 0.5
      : 0;
  const rawU = input.pos && Number.isFinite(input.pos.u) ? Math.abs(input.pos.u) : 0;
  const rimFrac = halfW > 0 ? clamp01(rawU / halfW) : 0;
  const rimFactor = clamp01((rimFrac - 0.35) / 0.57);

  let biomeBoost = 0;
  const gen = spec?.generator;
  if (gen === 'bioluminescent-fjords-v1') biomeBoost = 0.32;
  else if (gen === 'glacial-icecap-v1' || gen === 'glacial-lagoons-v1') biomeBoost = 0.24;
  else if (gen === 'orbital-ring-v1') biomeBoost = 0.18;
  else if (gen === 'oneill-banded-v1' && inOptionBWindow) biomeBoost = 0.12;

  const skyClear = clamp01(1 - caveOcclusion * 0.92);
  const isQuietMidday =
    daylight > 0.94 &&
    eclipseDepth <= 0.12 &&
    gateProx < 0.25 &&
    input.buildersGatePhase !== 'orbital' &&
    input.buildersGatePhase !== 'gate-transit';

  const rawAurora = isQuietMidday
    ? 0
    : clamp01(
        (nightFactor * 0.62 +
          rimFactor * 0.38 +
          biomeBoost +
          eclipseDepth * 0.45 +
          gateProx * 0.4) *
          skyClear,
      );

  return {
    mode,
    auroraIntensity: airDensity <= 0 ? 0 : rawAurora,
    eclipseDepth: airDensity <= 0 ? 0 : clamp01(eclipseDepth * skyClear),
    nightFactor,
    altitudeM,
    airDensity,
    wrecked,
    inOptionBWindow,
    gain: Number.isFinite(input.gain) ? Math.max(0, Math.min(2, input.gain)) : 0,
    reducedMotion: Boolean(input.reducedMotion),
    monoAudio: Boolean(input.monoAudio),
    seed: ringSpecSeedUint32(spec, 0x5a7f_3c91),
  };
}

/** Resolves live `AudioDirectorAuroraChoirStatus` from an `AuroraChoirSample` and active flag. */
export function resolveAudioDirectorAuroraChoirStatus(
  active: boolean,
  sample: Readonly<AuroraChoirSample>,
  precomputed?: Readonly<AuroraChoirTargets> | null,
): AudioDirectorAuroraChoirStatus {
  const t = precomputed ?? computeAuroraChoirTargets(sample);
  return {
    active,
    mode: sample.mode,
    auroraIntensity: sample.auroraIntensity,
    eclipseDepth: sample.eclipseDepth,
    nightFactor: sample.nightFactor,
    altitudeM: sample.altitudeM,
    airDensity: sample.airDensity,
    wrecked: sample.wrecked,
    inOptionBWindow: sample.inOptionBWindow,
    vacuumSilent: t.vacuumSilent,
    choirLevel: t.choirLevel,
    whisperLevel: t.whisperLevel,
    glintRateHz: t.glintRateHz,
    windowTransmission: t.windowTransmission,
  };
}

export interface BuildTidalEstuarySampleInput {
  readonly spec: RingSpec | null | undefined;
  readonly pos: RingPos | null | undefined;
  readonly groundH: number;
  readonly aglM: number;
  readonly heightM: number;
  readonly daylight: number;
  readonly windSpeedMps: number;
  readonly stormIntensity?: number;
  readonly caveEnclosure?: number;
  readonly gain: number;
  readonly reducedMotion: boolean;
  readonly monoAudio: boolean;
}

/** Resolves the curated wetland acoustic mode for a RingSpec generator, or `null` if non-wetland. */
export function resolveTidalEstuaryMode(
  spec: Pick<RingSpec, 'generator'> | null | undefined,
): TidalEstuaryMode | null {
  const gen = spec?.generator;
  if (gen === 'mangrove-deltas-v1') return 'mangrove-delta';
  if (gen === 'braided-delta-v1' || gen === 'archipelago-v1' || gen === 'tidal-flats-v1') {
    return 'tidal-flats';
  }
  if (gen === 'coral-atoll-v1' || gen === 'terraced-garden-v1' || gen === 'estuary-marshes-v1') {
    return 'salt-marsh';
  }
  if (gen === 'limestone-cenotes-v1' || gen === 'karst-towers-v1') return 'cenote-basin';
  return null;
}

/**
 * Maps live RingSpec, pose, elevation, AGL, daylight, wind, storm & cave occlusion into a
 * vacuum-honest, Option-B-honest `TidalEstuarySample` (exact `0.0000` silence in vacuum, on
 * wrecked hulks, over O'Neill Option B glass skylight bays, underwater, or high aloft).
 */
export function buildTidalEstuarySample(input: BuildTidalEstuarySampleInput): TidalEstuarySample {
  const spec = input.spec;
  const wrecked = spec?.condition === 'wrecked';
  const rawSpecDensity = spec?.atmosphere?.density;
  const specAirDensity =
    typeof rawSpecDensity === 'number' && Number.isFinite(rawSpecDensity)
      ? Math.max(0, Math.min(4, rawSpecDensity))
      : 1;
  const airDensity = wrecked || specAirDensity <= TIDAL_ESTUARY_VACUUM_DENSITY ? 0 : specAirDensity;
  const inOptionBWindow = isPoseInOptionBSkylightWindow(spec, input.pos);
  const groundH = Number.isFinite(input.groundH) ? input.groundH : 12;
  const aglM = Number.isFinite(input.aglM) ? Math.max(0, input.aglM) : 0;
  const heightM = Number.isFinite(input.heightM) ? input.heightM : groundH + aglM;
  const windSpeedMps = Number.isFinite(input.windSpeedMps)
    ? Math.max(0, Math.min(40, input.windSpeedMps))
    : 0;
  const storm = clamp01(input.stormIntensity ?? 0);
  const caveOcclusion = clamp01(input.caveEnclosure ?? 0);
  const duskFactor = clamp01(1 - clamp01(input.daylight));
  const curatedMode = resolveTidalEstuaryMode(spec);
  const oceanFraction =
    typeof spec?.oceanFraction === 'number' && Number.isFinite(spec.oceanFraction)
      ? clamp01(spec.oceanFraction)
      : 0;

  let mode: TidalEstuaryMode = curatedMode ?? 'tidal-flats';
  let baseAffinity = 0;
  if (curatedMode === 'mangrove-delta') baseAffinity = 0.95;
  else if (curatedMode === 'cenote-basin') baseAffinity = 0.85;
  else if (curatedMode === 'tidal-flats') baseAffinity = 0.78;
  else if (curatedMode === 'salt-marsh') baseAffinity = 0.72;
  else if (oceanFraction >= 0.25 && groundH >= -1 && groundH <= 10) {
    mode = 'tidal-flats';
    baseAffinity = 0.42;
  }

  // Smooth rolloff with elevation, AGL, underwater submersion, and deep subterranean occlusion.
  const submerged = heightM < -0.5;
  const elevFade = groundH <= 18 ? 1 : clamp01(1 - (groundH - 18) / 72);
  const aglFade = aglM <= 15 ? 1 : clamp01(1 - (aglM - 15) / 65);
  const openAir = clamp01(1 - caveOcclusion * 0.9);
  const rawPresence =
    airDensity <= 0 || inOptionBWindow || submerged
      ? 0
      : clamp01(baseAffinity * elevFade * aglFade * openAir);

  const tideSurge = clamp01(0.32 + storm * 0.38 + (windSpeedMps / 40) * 0.3);

  return {
    mode,
    wetlandPresence: rawPresence,
    tideSurge,
    windSpeedMps,
    duskFactor,
    airDensity,
    wrecked,
    inOptionBWindow,
    gain: Number.isFinite(input.gain) ? Math.max(0, Math.min(2, input.gain)) : 0,
    reducedMotion: Boolean(input.reducedMotion),
    monoAudio: Boolean(input.monoAudio),
    seed: ringSpecSeedUint32(spec, 0x4e8c_19a5),
  };
}

/** Resolves live `AudioDirectorTidalEstuaryStatus` from a `TidalEstuarySample` and active flag. */
export function resolveAudioDirectorTidalEstuaryStatus(
  active: boolean,
  sample: Readonly<TidalEstuarySample>,
  precomputed?: Readonly<TidalEstuaryTargets> | null,
): AudioDirectorTidalEstuaryStatus {
  const t = precomputed ?? computeTidalEstuaryTargets(sample);
  return {
    active,
    mode: sample.mode,
    wetlandPresence: sample.wetlandPresence,
    tideSurge: sample.tideSurge,
    windSpeedMps: sample.windSpeedMps,
    duskFactor: sample.duskFactor,
    airDensity: sample.airDensity,
    wrecked: sample.wrecked,
    inOptionBWindow: sample.inOptionBWindow,
    vacuumSilent: t.vacuumSilent,
    optionBSilent: t.optionBSilent,
    reedLevel: t.reedLevel,
    tideLevel: t.tideLevel,
    bubbleRateHz: t.bubbleRateHz,
    callRateHz: t.callRateHz,
  };
}

export interface BuildRedwoodCanopySampleInput {
  readonly spec: RingSpec | null | undefined;
  readonly pos: RingPos | null | undefined;
  readonly groundH: number;
  readonly aglM: number;
  readonly heightM: number;
  readonly daylight: number;
  readonly windSpeedMps: number;
  readonly stormIntensity?: number;
  readonly caveEnclosure?: number;
  readonly gain: number;
  readonly reducedMotion: boolean;
  readonly monoAudio: boolean;
}

/** Resolves the curated old-growth forest acoustic mode for a RingSpec generator, or `null` if non-forest. */
export function resolveRedwoodCanopyMode(
  spec: Pick<RingSpec, 'generator'> | null | undefined,
): RedwoodCanopyMode | null {
  const gen = spec?.generator;
  if (gen === 'redwood-calderas-v1') return 'redwood-grove';
  if (gen === 'cloud-forest-v1') return 'cloud-canopy';
  if (gen === 'terraced-garden-v1' || gen === 'karst-towers-v1') return 'mist-ravine';
  if (gen === 'ring-v1' || gen === 'oneill-habitat-v1' || gen === 'oneill-banded-v1') {
    return 'timber-ridge';
  }
  return null;
}

/**
 * Maps live RingSpec, pose, elevation, AGL, daylight, wind, storm & cave occlusion into a
 * vacuum-honest, Option-B-honest `RedwoodCanopySample` (exact `0.0000` silence in vacuum, on
 * wrecked hulks, over O'Neill Option B glass skylight bays, underwater, or high above tree line).
 */
export function buildRedwoodCanopySample(
  input: BuildRedwoodCanopySampleInput,
): RedwoodCanopySample {
  const spec = input.spec;
  const wrecked = spec?.condition === 'wrecked';
  const rawSpecDensity = spec?.atmosphere?.density;
  const specAirDensity =
    typeof rawSpecDensity === 'number' && Number.isFinite(rawSpecDensity)
      ? Math.max(0, Math.min(4, rawSpecDensity))
      : 1;
  const airDensity =
    wrecked || specAirDensity <= REDWOOD_CANOPY_VACUUM_DENSITY ? 0 : specAirDensity;
  const inOptionBWindow = isPoseInOptionBSkylightWindow(spec, input.pos);
  const groundH = Number.isFinite(input.groundH) ? input.groundH : 25;
  const aglM = Number.isFinite(input.aglM) ? Math.max(0, input.aglM) : 0;
  const heightM = Number.isFinite(input.heightM) ? input.heightM : groundH + aglM;
  const windSpeedMps = Number.isFinite(input.windSpeedMps)
    ? Math.max(0, Math.min(40, input.windSpeedMps))
    : 0;
  const storm = clamp01(input.stormIntensity ?? 0);
  const caveOcclusion = clamp01(input.caveEnclosure ?? 0);
  const duskFactor = clamp01(1 - clamp01(input.daylight));
  const curatedMode = resolveRedwoodCanopyMode(spec);

  const mode: RedwoodCanopyMode = curatedMode ?? 'redwood-grove';
  let baseAffinity = 0;
  if (curatedMode === 'redwood-grove') baseAffinity = 0.96;
  else if (curatedMode === 'cloud-canopy') baseAffinity = 0.9;
  else if (curatedMode === 'mist-ravine') baseAffinity = 0.72;
  else if (curatedMode === 'timber-ridge') baseAffinity = 0.52;

  const submerged = heightM < -0.5 || groundH < 2;
  const elevFade = groundH <= 320 ? 1 : clamp01(1 - (groundH - 320) / 260);
  const aglFade = aglM <= 20 ? 1 : clamp01(1 - (aglM - 20) / 70);
  const openAir = clamp01(1 - caveOcclusion * 0.92);
  const rawCanopy =
    airDensity <= 0 || inOptionBWindow || submerged
      ? 0
      : clamp01(baseAffinity * elevFade * aglFade * openAir);

  const mistMoisture = clamp01(
    (curatedMode === 'cloud-canopy' ? 0.68 : curatedMode === 'redwood-grove' ? 0.55 : 0.35) +
      storm * 0.35 +
      duskFactor * 0.12,
  );

  return {
    mode,
    canopyDensity: rawCanopy,
    mistMoisture,
    windSpeedMps,
    duskFactor,
    airDensity,
    wrecked,
    inOptionBWindow,
    gain: Number.isFinite(input.gain) ? Math.max(0, Math.min(2, input.gain)) : 0,
    reducedMotion: Boolean(input.reducedMotion),
    monoAudio: Boolean(input.monoAudio),
    seed: ringSpecSeedUint32(spec, 0x3b6d_8a27),
  };
}

/** Resolves live `AudioDirectorRedwoodCanopyStatus` from a `RedwoodCanopySample` and active flag. */
export function resolveAudioDirectorRedwoodCanopyStatus(
  active: boolean,
  sample: Readonly<RedwoodCanopySample>,
  precomputed?: Readonly<RedwoodCanopyTargets> | null,
): AudioDirectorRedwoodCanopyStatus {
  const t = precomputed ?? computeRedwoodCanopyTargets(sample);
  return {
    active,
    mode: sample.mode,
    canopyDensity: sample.canopyDensity,
    mistMoisture: sample.mistMoisture,
    windSpeedMps: sample.windSpeedMps,
    duskFactor: sample.duskFactor,
    airDensity: sample.airDensity,
    wrecked: sample.wrecked,
    inOptionBWindow: sample.inOptionBWindow,
    vacuumSilent: t.vacuumSilent,
    optionBSilent: t.optionBSilent,
    needleLevel: t.needleLevel,
    trunkLevel: t.trunkLevel,
    dripRateHz: t.dripRateHz,
    callRateHz: t.callRateHz,
  };
}

export interface BuildObsidianSteppeSampleInput {
  readonly spec: RingSpec | null | undefined;
  readonly pos: RingPos | null | undefined;
  readonly groundH: number;
  readonly aglM: number;
  readonly heightM: number;
  readonly daylight: number;
  readonly windSpeedMps: number;
  readonly stormIntensity?: number;
  readonly caveEnclosure?: number;
  readonly gain: number;
  readonly reducedMotion: boolean;
  readonly monoAudio: boolean;
}

/** Resolves the curated basalt/obsidian steppe acoustic mode for a RingSpec generator, or `null` if non-steppe. */
export function resolveObsidianSteppeMode(
  spec: Pick<RingSpec, 'generator'> | null | undefined,
): ObsidianSteppeMode | null {
  const gen = typeof spec?.generator === 'string' ? spec.generator.trim().toLowerCase() : '';
  if (gen === 'basalt-columns-v1') return 'basalt-harp';
  if (gen === 'obsidian-steppes-v1') return 'obsidian-plain';
  if (gen === 'sea-stacks-v1') return 'sea-stack';
  if (gen === 'mesa-buttes-v1' || gen === 'badlands-hoodoos-v1') return 'mesa-rim';
  return null;
}

/**
 * Maps live RingSpec, pose, elevation, AGL, daylight, wind, storm & cave occlusion into a
 * vacuum-honest, Option-B-honest `ObsidianSteppeSample` (exact `0.0000` silence in vacuum, on
 * wrecked hulks, over O'Neill Option B glass skylight bays, underwater, or high aloft).
 */
export function buildObsidianSteppeSample(
  input: BuildObsidianSteppeSampleInput,
): ObsidianSteppeSample {
  const spec = input.spec;
  const wrecked = spec?.condition === 'wrecked';
  const rawSpecDensity = spec?.atmosphere?.density;
  const specAirDensity =
    typeof rawSpecDensity === 'number' && Number.isFinite(rawSpecDensity)
      ? Math.max(0, Math.min(4, rawSpecDensity))
      : 1;
  const airDensity =
    wrecked || specAirDensity <= OBSIDIAN_STEPPE_VACUUM_DENSITY ? 0 : specAirDensity;
  const inOptionBWindow = isPoseInOptionBSkylightWindow(spec, input.pos);
  const groundH = Number.isFinite(input.groundH) ? input.groundH : 25;
  const aglM = Number.isFinite(input.aglM) ? Math.max(0, input.aglM) : 0;
  const heightM = Number.isFinite(input.heightM) ? input.heightM : groundH + aglM;
  const windSpeedMps = Number.isFinite(input.windSpeedMps)
    ? Math.max(0, Math.min(40, input.windSpeedMps))
    : 0;
  const storm = clamp01(input.stormIntensity ?? 0);
  const caveOcclusion = clamp01(input.caveEnclosure ?? 0);
  const daylight = clamp01(input.daylight);
  const curatedMode = resolveObsidianSteppeMode(spec);

  const mode: ObsidianSteppeMode = curatedMode ?? 'basalt-harp';
  let baseAffinity = 0;
  if (curatedMode === 'basalt-harp') baseAffinity = 0.96;
  else if (curatedMode === 'obsidian-plain') baseAffinity = 0.94;
  else if (curatedMode === 'sea-stack') baseAffinity = 0.84;
  else if (curatedMode === 'mesa-rim') baseAffinity = 0.72;

  const submerged = heightM < -0.5 || groundH < -1;
  const aglFade = aglM <= 25 ? 1 : clamp01(1 - (aglM - 25) / 95);
  const openAir = clamp01(1 - caveOcclusion * 0.9);
  const steppePresence =
    airDensity <= 0 || inOptionBWindow || submerged ? 0 : clamp01(baseAffinity * aglFade * openAir);

  const baseDryness =
    curatedMode === 'obsidian-plain'
      ? 0.88
      : curatedMode === 'mesa-rim'
        ? 0.8
        : curatedMode === 'sea-stack'
          ? 0.45
          : 0.72;
  const mineralDryness = clamp01(baseDryness - storm * 0.35);

  // Peaks during dawn/dusk cooling gradients and remains elevated at night.
  const twilightGradient = 1 - Math.abs(2 * daylight - 1);
  const thermalShift = clamp01(0.25 + 0.55 * twilightGradient + 0.2 * (1 - daylight));

  return {
    mode,
    steppePresence,
    mineralDryness,
    windSpeedMps,
    thermalShift,
    airDensity,
    wrecked,
    inOptionBWindow,
    gain: Number.isFinite(input.gain) ? Math.max(0, Math.min(2, input.gain)) : 0,
    reducedMotion: Boolean(input.reducedMotion),
    monoAudio: Boolean(input.monoAudio),
    seed: ringSpecSeedUint32(spec, 0x5c2e_91b3),
  };
}

/** Resolves live `AudioDirectorObsidianSteppeStatus` from an `ObsidianSteppeSample` and active flag. */
export function resolveAudioDirectorObsidianSteppeStatus(
  active: boolean,
  sample: Readonly<ObsidianSteppeSample>,
  precomputed?: Readonly<ObsidianSteppeTargets> | null,
): AudioDirectorObsidianSteppeStatus {
  const t = precomputed ?? computeObsidianSteppeTargets(sample);
  return {
    active,
    mode: sample.mode,
    steppePresence: sample.steppePresence,
    mineralDryness: sample.mineralDryness,
    windSpeedMps: sample.windSpeedMps,
    thermalShift: sample.thermalShift,
    airDensity: sample.airDensity,
    wrecked: sample.wrecked,
    inOptionBWindow: sample.inOptionBWindow,
    vacuumSilent: t.vacuumSilent,
    optionBSilent: t.optionBSilent,
    harpLevel: t.harpLevel,
    humLevel: t.humLevel,
    shardRateHz: t.shardRateHz,
    columnRateHz: t.columnRateHz,
  };
}

export interface BuildCoralLagoonSampleInput {
  readonly spec: RingSpec | null | undefined;
  readonly pos: RingPos | null | undefined;
  readonly groundH: number;
  readonly aglM: number;
  readonly heightM: number;
  readonly daylight: number;
  readonly windSpeedMps: number;
  readonly stormIntensity?: number;
  readonly caveEnclosure?: number;
  readonly gain: number;
  readonly reducedMotion: boolean;
  readonly monoAudio: boolean;
}

/** Resolves the curated coral reef / lagoon acoustic mode for a RingSpec generator, or `null` if non-reef. */
export function resolveCoralLagoonMode(
  spec: Pick<RingSpec, 'generator'> | null | undefined,
): CoralLagoonMode | null {
  const gen = typeof spec?.generator === 'string' ? spec.generator.trim().toLowerCase() : '';
  if (gen === 'coral-atoll-v1') return 'atoll-reef';
  if (gen === 'bioluminescent-fjords-v1') return 'biolum-shoal';
  if (gen === 'archipelago-v1') return 'tide-pool';
  if (gen === 'sea-stacks-v1') return 'kelp-cove';
  return null;
}

/**
 * Maps live RingSpec, pose, elevation, AGL, daylight, wind, storm & cave occlusion into a
 * vacuum-honest, Option-B-honest `CoralLagoonSample` (exact `0.0000` silence in vacuum, on
 * wrecked hulks, over O'Neill Option B glass skylight bays, deep underwater, or high aloft).
 */
export function buildCoralLagoonSample(input: BuildCoralLagoonSampleInput): CoralLagoonSample {
  const spec = input.spec;
  const wrecked = spec?.condition === 'wrecked';
  const rawSpecDensity = spec?.atmosphere?.density;
  const specAirDensity =
    typeof rawSpecDensity === 'number' && Number.isFinite(rawSpecDensity)
      ? Math.max(0, Math.min(4, rawSpecDensity))
      : 1;
  const airDensity = wrecked || specAirDensity <= CORAL_LAGOON_VACUUM_DENSITY ? 0 : specAirDensity;
  const inOptionBWindow = isPoseInOptionBSkylightWindow(spec, input.pos);
  const groundH = Number.isFinite(input.groundH) ? input.groundH : 12;
  const aglM = Number.isFinite(input.aglM) ? Math.max(0, input.aglM) : 0;
  const heightM = Number.isFinite(input.heightM) ? input.heightM : groundH + aglM;
  const windSpeedMps = Number.isFinite(input.windSpeedMps)
    ? Math.max(0, Math.min(40, input.windSpeedMps))
    : 0;
  const storm = clamp01(input.stormIntensity ?? 0);
  const caveOcclusion = clamp01(input.caveEnclosure ?? 0);
  const daylight = clamp01(input.daylight);
  const curatedMode = resolveCoralLagoonMode(spec);

  const mode: CoralLagoonMode = curatedMode ?? 'atoll-reef';
  let baseAffinity = 0;
  if (curatedMode === 'atoll-reef') baseAffinity = 0.96;
  else if (curatedMode === 'biolum-shoal') baseAffinity = 0.92;
  else if (curatedMode === 'tide-pool') baseAffinity = 0.86;
  else if (curatedMode === 'kelp-cove') baseAffinity = 0.72;

  const deepSubmerged = heightM < -2.5;
  const shoreProximity = groundH <= 35 ? 1 : clamp01(1 - (groundH - 35) / 115);
  const aglFade = aglM <= 18 ? 1 : clamp01(1 - (aglM - 18) / 72);
  const openAir = clamp01(1 - caveOcclusion * 0.9);
  const lagoonPresence =
    airDensity <= 0 || inOptionBWindow || deepSubmerged
      ? 0
      : clamp01(baseAffinity * shoreProximity * aglFade * openAir);

  const baseVitality =
    curatedMode === 'biolum-shoal'
      ? 0.92
      : curatedMode === 'atoll-reef'
        ? 0.88
        : curatedMode === 'tide-pool'
          ? 0.76
          : 0.68;
  const reefVitality = clamp01(baseVitality - storm * 0.22);

  // Crepuscular snapping-shrimp chorus peaks at dawn/dusk and stays elevated at night.
  const twilightGradient = 1 - Math.abs(2 * daylight - 1);
  const duskFactor = clamp01(0.2 + 0.55 * twilightGradient + 0.25 * (1 - daylight));

  return {
    mode,
    lagoonPresence,
    reefVitality,
    windSpeedMps,
    duskFactor,
    airDensity,
    wrecked,
    inOptionBWindow,
    gain: Number.isFinite(input.gain) ? Math.max(0, Math.min(2, input.gain)) : 0,
    reducedMotion: Boolean(input.reducedMotion),
    monoAudio: Boolean(input.monoAudio),
    seed: ringSpecSeedUint32(spec, 0x71a4_3d95),
  };
}

/** Resolves live `AudioDirectorCoralLagoonStatus` from a `CoralLagoonSample` and active flag. */
export function resolveAudioDirectorCoralLagoonStatus(
  active: boolean,
  sample: Readonly<CoralLagoonSample>,
  precomputed?: Readonly<CoralLagoonTargets> | null,
): AudioDirectorCoralLagoonStatus {
  const t = precomputed ?? computeCoralLagoonTargets(sample);
  return {
    active,
    mode: sample.mode,
    lagoonPresence: sample.lagoonPresence,
    reefVitality: sample.reefVitality,
    windSpeedMps: sample.windSpeedMps,
    duskFactor: sample.duskFactor,
    airDensity: sample.airDensity,
    wrecked: sample.wrecked,
    inOptionBWindow: sample.inOptionBWindow,
    vacuumSilent: t.vacuumSilent,
    optionBSilent: t.optionBSilent,
    surfLevel: t.surfLevel,
    swellLevel: t.swellLevel,
    shrimpRateHz: t.shrimpRateHz,
    bubbleRateHz: t.bubbleRateHz,
  };
}

export interface BuildBiomeAmbienceInput {
  readonly spec: RingSpec | null | undefined;
  readonly pos: RingPos | null | undefined;
  readonly altitudeM: number;
  readonly groundH: number;
  readonly windSpeedMps: number;
  readonly daylight: number;
  readonly gain: number;
  readonly reducedMotion: boolean;
  readonly monoAudio: boolean;
}

/** Maps live RingSpec, pose, terrain elevation, daylight, and a11y mix into a `BiomeAmbienceSample`. */
export function buildBiomeAmbienceSample(input: BuildBiomeAmbienceInput): BiomeAmbienceSample {
  const spec = input.spec;
  const altitudeM = Number.isFinite(input.altitudeM) ? input.altitudeM : 12;
  const groundH = Number.isFinite(input.groundH) ? input.groundH : 10;
  const aglM = Math.max(0, altitudeM - groundH);
  const oceanFraction =
    typeof spec?.oceanFraction === 'number' && Number.isFinite(spec.oceanFraction)
      ? clamp01(spec.oceanFraction)
      : 0.4;
  const rawDensity = spec?.atmosphere?.density;
  const airDensity =
    typeof rawDensity === 'number' && Number.isFinite(rawDensity)
      ? Math.max(0, Math.min(4, rawDensity))
      : 1;
  const biomeMix = deriveHabitatBiomeMix(groundH, aglM, oceanFraction);
  const inOptionBWindow = isPoseInOptionBWindow(spec, input.pos);
  const submerged = oceanFraction > 0.02 && altitudeM < -0.25;
  const rawSeed: unknown = spec?.seed;
  let seed = 0x243f_6a88;
  if (typeof rawSeed === 'bigint') {
    seed = Number(BigInt.asUintN(32, rawSeed)) >>> 0 || seed;
  } else if (typeof rawSeed === 'number' && Number.isFinite(rawSeed)) {
    seed = rawSeed >>> 0 || seed;
  } else if (typeof rawSeed === 'string' && rawSeed.length > 0) {
    let h = 2166136261;
    for (let i = 0; i < rawSeed.length; i++) {
      h ^= rawSeed.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    seed = h >>> 0 || seed;
  }

  return {
    altitudeM,
    groundH,
    windSpeedMps: Number.isFinite(input.windSpeedMps) ? Math.max(0, input.windSpeedMps) : 0,
    forestDensity: submerged ? 0 : biomeMix.forestCanopy,
    oceanFraction,
    airDensity,
    daylight: clamp01(input.daylight),
    ends: spec?.ends === 'caps' ? 'caps' : 'rim',
    radiusM:
      typeof spec?.radiusM === 'number' && Number.isFinite(spec.radiusM) && spec.radiusM > 0
        ? spec.radiusM
        : 3e9,
    inOptionBWindow,
    wrecked: spec?.condition === 'wrecked',
    submerged,
    gain: Number.isFinite(input.gain) ? Math.max(0, Math.min(2, input.gain)) : 0,
    reducedMotion: Boolean(input.reducedMotion),
    monoAudio: Boolean(input.monoAudio),
    seed,
  };
}

/** Resolves live `AudioDirectorBiomeStatus` from a `BiomeAmbienceSample` and active flag. */
export function resolveAudioDirectorBiomeStatus(
  active: boolean,
  sample: Readonly<BiomeAmbienceSample>,
  precomputed?: Readonly<BiomeAmbienceTargets> | null,
): AudioDirectorBiomeStatus {
  const t = precomputed ?? computeBiomeAmbienceTargets(sample);
  return {
    active,
    coastalSurf: t.coastalSurf,
    canopyRustle: t.canopyRustle,
    alpineWind: t.alpineWind,
    avianChorus: t.avianChorus,
    cricketChorus: t.cricketChorus,
    axialHum: t.axialHum,
    inOptionBWindow: sample.inOptionBWindow,
    submerged: sample.submerged,
  };
}

/** Derives habitat micro-ambience biome weights from local terrain height & AGL altitude. */
export function deriveHabitatBiomeMix(
  groundH: number,
  aglM: number,
  oceanFraction = 0.4,
): {
  readonly biome: HabitatBiomeKind;
  readonly forestCanopy: number;
  readonly meadowOpenness: number;
  readonly coastProximity: number;
} {
  const safeGround = Number.isFinite(groundH) ? groundH : 12;
  const safeAgl = Number.isFinite(aglM) ? Math.max(0, aglM) : 2;
  const hasOcean = Number.isFinite(oceanFraction) && oceanFraction > 0.05;

  if (safeAgl > 550 || safeGround > 450) {
    return { biome: 'alpine', forestCanopy: 0.1, meadowOpenness: 0.45, coastProximity: 0 };
  }
  if (hasOcean && safeGround <= 10) {
    const prox = clamp01(1 - Math.max(0, safeGround) / 12);
    return {
      biome: 'coast',
      forestCanopy: 0.15,
      meadowOpenness: 0.35,
      coastProximity: Math.max(0.35, prox),
    };
  }
  if (safeGround > 160) {
    return { biome: 'meadow', forestCanopy: 0.3, meadowOpenness: 0.75, coastProximity: 0 };
  }
  return { biome: 'forest', forestCanopy: 0.65, meadowOpenness: 0.3, coastProximity: 0 };
}

/**
 * Classifies live locomotion mode for `traversal-audio` across walk (`4.0`), sprint (`9.5`),
 * dash (`15.0 m/s`), Suit→Glider glide, airborne jump/fall, and high-speed Fly.
 */
export function classifyTraversalMode(
  simMode: 'walk' | 'fly',
  grounded: boolean,
  horizontalSpeedMps: number,
  verticalSpeedMps: number,
): TraversalMode {
  if (simMode === 'fly') return 'fly';
  const speed = Number.isFinite(horizontalSpeedMps) ? Math.max(0, horizontalSpeedMps) : 0;
  const vz = Number.isFinite(verticalSpeedMps) ? verticalSpeedMps : 0;
  if (!grounded) {
    if (speed >= 7.0 && vz <= 2.5 && vz >= -45) return 'glider';
    return 'airborne';
  }
  if (speed >= 12.5) return 'dash';
  if (speed >= 6.8) return 'sprint';
  return 'walk';
}

/**
 * Resolves the active `TraversalSurface` (`grass`, `sand`, `rock`, `snow`, `shallow_water`,
 * or `metal` for O'Neill Option B cylinder mullions/window decks) from live `RingSpec` and pose.
 */
export function resolveTraversalSurfaceForPose(
  spec:
    | Pick<RingSpec, 'ends' | 'bands' | 'circumferenceM' | 'oceanFraction' | 'generator'>
    | null
    | undefined,
  pos: RingPos,
  groundH: number,
  aglM: number,
): TraversalSurface {
  // O'Neill Option B banded cylinders: mullion borders & window strips ring as structural metal.
  const stripCount = resolveOptionBStripCount(spec);
  if (
    stripCount >= 2 &&
    spec &&
    typeof spec.circumferenceM === 'number' &&
    Number.isFinite(spec.circumferenceM) &&
    spec.circumferenceM > 0
  ) {
    const circ = spec.circumferenceM;
    const rawS = absS(pos);
    const wrappedS = ((rawS % circ) + circ) % circ;
    const stripPos = (wrappedS / circ) * stripCount;
    const stripIndex = Math.floor(stripPos) % stripCount;
    const fracInStrip = stripPos - Math.floor(stripPos);
    if (stripIndex % 2 === 1 || fracInStrip < 0.025 || fracInStrip > 0.975) {
      return 'metal';
    }
  }

  const safeGround = Number.isFinite(groundH) ? groundH : 12;
  const safeAgl = Number.isFinite(aglM) ? Math.max(0, aglM) : 0;
  const hasOcean =
    typeof spec?.oceanFraction === 'number' &&
    Number.isFinite(spec.oceanFraction) &&
    spec.oceanFraction > 0.05;

  if (hasOcean && safeGround <= 1.2 && safeAgl <= 2.5) return 'shallow_water';
  if (hasOcean && safeGround <= 6.5) return 'sand';
  if (safeGround >= 420) return 'snow';
  if (safeGround >= 180) return 'rock';
  return 'grass';
}

/**
 * Detects an earned shadow-square eclipse transition: the listener was previously in daylight
 * (`sunVisible >= 0.55`) and enters an eclipse (`sunVisible <= 0.18` while twilight/arch sky light
 * remains above `0.08`), guarded by a 2-minute cooldown.
 */
export function detectEclipseTransition(
  tracker: EclipseTracker,
  sunVisible: number,
  skyLight: number,
  nowMs: number,
): boolean {
  if (!tracker || typeof tracker !== 'object') return false;
  const sun = clamp01(sunVisible);
  const sky = clamp01(skyLight);
  const now = Number.isFinite(nowMs) ? nowMs : 0;

  if (Number.isFinite(tracker.lastEclipseBloomMs) && now < tracker.lastEclipseBloomMs) {
    tracker.lastEclipseBloomMs = now - ECLIPSE_BLOOM_COOLDOWN_MS;
  }

  if (sun >= ECLIPSE_SUNLIT_MIN) {
    tracker.wasSunlit = true;
    tracker.inEclipse = false;
    return false;
  }

  if (
    tracker.wasSunlit &&
    !tracker.inEclipse &&
    sun <= ECLIPSE_ONSET_SUN_MAX &&
    sky >= ECLIPSE_SKY_MIN
  ) {
    tracker.inEclipse = true;
    if (now - tracker.lastEclipseBloomMs >= ECLIPSE_BLOOM_COOLDOWN_MS) {
      tracker.lastEclipseBloomMs = now;
      return true;
    }
  }

  return false;
}

/**
 * Projects an `AcousticCue` into `@arcward/ui`'s `AUDIO_SOUNDSCAPE_CUE_EVENT` directional caption
 * format (`left` / `center` / `right`) relative to the listener's live camera yaw (`0 = +s`, `+90° = +u`).
 */
export function acousticCueToCaptionDetail(
  cue: AcousticCue,
  listenerYawRad = 0,
): AudioCaptionDetail {
  let pan = 0;
  if (typeof cue.bearingDeg === 'number' && Number.isFinite(cue.bearingDeg)) {
    const bearingRad = (cue.bearingDeg * Math.PI) / 180;
    const yaw = Number.isFinite(listenerYawRad) ? listenerYawRad : 0;
    // Camera right axis in ring-local (s, u) matches `projectDirectionPan`: (-sin(yaw), cos(yaw)).
    const ds = Math.cos(bearingRad);
    const du = Math.sin(bearingRad);
    const rawPan = -Math.sin(yaw) * ds + Math.cos(yaw) * du;
    if (Number.isFinite(rawPan)) {
      const clamped = Math.max(-1, Math.min(1, rawPan));
      pan = Math.abs(clamped) < 1e-4 ? 0 : Math.round(clamped * 100) / 100;
    }
  }

  const direction: 'left' | 'center' | 'right' =
    pan <= -0.25 ? 'left' : pan >= 0.25 ? 'right' : 'center';

  return {
    kind: `director-${cue.kind}`,
    label: cue.caption,
    direction,
    pan,
    intensity: clamp01(cue.intensity),
    tsMs: Number.isFinite(cue.timestampMs) ? cue.timestampMs : 0,
  };
}

interface KeyLikeEvent {
  readonly code?: string;
  readonly altKey?: boolean;
  readonly shiftKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
  readonly repeat?: boolean;
  readonly isComposing?: boolean;
  readonly keyCode?: number;
  readonly defaultPrevented?: boolean;
  readonly target?: unknown;
  composedPath?: () => unknown[];
}

function isEditableElement(node: unknown): boolean {
  if (!node || typeof node !== 'object') return false;
  const el = node as {
    tagName?: string;
    isContentEditable?: boolean;
    getAttribute?: (name: string) => string | null;
  };
  if (el.isContentEditable) return true;
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (typeof el.getAttribute === 'function') {
    const role = el.getAttribute('role');
    if (role === 'textbox' || role === 'searchbox' || role === 'combobox') return true;
    const ce = el.getAttribute('contenteditable');
    if (ce !== null && ce !== 'false') return true;
  }
  return false;
}

function hasBlockingUiState(doc: Pick<Document, 'querySelector'> | null | undefined): boolean {
  if (!doc || typeof doc.querySelector !== 'function') return false;
  try {
    if (doc.querySelector('.aw-ui.aw-clean') !== null) return true;
    if (doc.querySelector('dialog[open], [aria-modal="true"]:not([hidden])') !== null) return true;
  } catch {
    return false;
  }
  return false;
}

/**
 * Guards collision-free `Alt+Shift+D` master mute toggle against IME composition, key repeat,
 * Ctrl/Meta combos, editable controls (including Shadow DOM `composedPath()`), open modals,
 * and Clean View (`.aw-ui.aw-clean`).
 */
export function shouldToggleAudioDirectorMute(
  ev: KeyLikeEvent,
  doc?: Pick<Document, 'querySelector'> | null,
): boolean {
  if (!ev || ev.defaultPrevented || ev.repeat || ev.isComposing || ev.keyCode === 229) {
    return false;
  }
  if (ev.code !== AUDIO_DIRECTOR_MUTE_HOTKEY_CODE) return false;
  if (!ev.altKey || !ev.shiftKey || ev.ctrlKey || ev.metaKey) return false;

  if (isEditableElement(ev.target)) return false;
  if (typeof ev.composedPath === 'function') {
    try {
      const path = ev.composedPath();
      for (let i = 0; i < path.length; i++) {
        if (isEditableElement(path[i])) return false;
      }
    } catch {
      // Ignore synthetic event path failures.
    }
  }
  if (hasBlockingUiState(doc)) return false;
  return true;
}

// Lightweight zero-import runtime status formatters used by `boot.ts` (#4765): when an engine
// handle is running, `precomputed` carries the live `Targets` produced by the lazy engine; while
// dormant/not-yet-loaded, these emit zeroed silent targets without statically bundling all 17
// `compute*Targets` functions from `packages/audio/src/*/types.ts`.

export function formatAudioDirectorWaterStatus(
  active: boolean,
  sample: Readonly<WaterAcousticsSample>,
  precomputed?: Readonly<WaterAcousticsTargets> | null,
): AudioDirectorWaterStatus {
  if (precomputed) {
    return {
      active,
      submerged: precomputed.submerged,
      hydrophoneRumble: precomputed.hydrophoneRumble,
      waveLap: precomputed.waveLap,
      cascadeHiss: precomputed.cascadeHiss,
      inOptionBWindow: sample.inOptionBWindow,
      airDensity: sample.airDensity,
    };
  }
  return {
    active,
    submerged: false,
    hydrophoneRumble: 0,
    waveLap: 0,
    cascadeHiss: 0,
    inOptionBWindow: sample.inOptionBWindow,
    airDensity: sample.airDensity,
  };
}

export function formatAudioDirectorCylinderStatus(
  active: boolean,
  sample: Readonly<CylinderResonanceSample>,
  precomputed?: Readonly<CylinderResonanceTargets> | null,
): AudioDirectorCylinderStatus {
  if (precomputed) {
    return {
      active,
      coriolisBed: precomputed.coriolisBed,
      coriolisBaseHz: precomputed.coriolisBaseHz,
      landDampTone: precomputed.landDampTone,
      windowShimmer: precomputed.windowShimmer,
      axialCavernAir: precomputed.axialCavernAir,
      inOptionBWindow: precomputed.inOptionBWindow,
      axialRatio: precomputed.axialRatio,
      airDensity: sample.airDensity,
    };
  }
  return {
    active,
    coriolisBed: 0,
    coriolisBaseHz: 0,
    landDampTone: 0,
    windowShimmer: 0,
    axialCavernAir: 0,
    inOptionBWindow: Boolean(sample.inOptionBWindow),
    axialRatio: 0,
    airDensity: sample.airDensity,
  };
}

export function formatAudioDirectorVolcanicStatus(
  active: boolean,
  sample: Readonly<VolcanicGeothermalSample>,
  precomputed?: Readonly<VolcanicGeothermalTargets> | null,
): AudioDirectorVolcanicStatus {
  if (precomputed) {
    return {
      active,
      biomeMode: precomputed.biomeMode,
      fumaroleSteam: precomputed.fumaroleSteam,
      springBubbles: precomputed.springBubbles,
      calderaTremor: precomputed.calderaTremor,
      inOptionBWindow: precomputed.inOptionBWindow,
      airDensity: sample.airDensity,
    };
  }
  return {
    active,
    biomeMode: 'inactive',
    fumaroleSteam: 0,
    springBubbles: 0,
    calderaTremor: 0,
    inOptionBWindow: sample.inOptionBWindow,
    airDensity: sample.airDensity,
  };
}

export function formatAudioDirectorGlacierStatus(
  active: boolean,
  sample: Readonly<AlpineGlacierSample>,
  precomputed?: Readonly<AlpineGlacierTargets> | null,
): AudioDirectorGlacierStatus {
  if (precomputed) {
    return {
      active,
      biomeMode: precomputed.biomeMode,
      subIceCreak: precomputed.subIceCreak,
      calvingRate: precomputed.calvingRate,
      spindriftHiss: precomputed.spindriftHiss,
      meltRivulet: precomputed.meltRivulet,
      inOptionBWindow: precomputed.inOptionBWindow,
      airDensity: sample.airDensity,
    };
  }
  return {
    active,
    biomeMode: 'inactive',
    subIceCreak: 0,
    calvingRate: 0,
    spindriftHiss: 0,
    meltRivulet: 0,
    inOptionBWindow: sample.inOptionBWindow,
    airDensity: sample.airDensity,
  };
}

export function formatAudioDirectorDesertStatus(
  active: boolean,
  sample: Readonly<DesertCanyonSample>,
  precomputed?: Readonly<DesertCanyonTargets> | null,
): AudioDirectorDesertStatus {
  if (precomputed) {
    return {
      active,
      biomeMode: precomputed.biomeMode,
      singingDune: precomputed.singingDune,
      canyonWhistle: precomputed.canyonWhistle,
      saltCrackle: precomputed.saltCrackle,
      sandSaltation: precomputed.sandSaltation,
      inOptionBWindow: precomputed.inOptionBWindow,
      airDensity: sample.airDensity,
    };
  }
  return {
    active,
    biomeMode: 'inactive',
    singingDune: 0,
    canyonWhistle: 0,
    saltCrackle: 0,
    sandSaltation: 0,
    inOptionBWindow: sample.inOptionBWindow,
    airDensity: sample.airDensity,
  };
}

export function formatAudioDirectorShelterStatus(
  active: boolean,
  sample: Readonly<ShelterHearthSample>,
  precomputed?: Readonly<ShelterHearthTargets> | null,
): AudioDirectorShelterStatus {
  if (precomputed) {
    return {
      active,
      enclosure: sample.enclosure,
      hearthLit: sample.hearthLit,
      hearthWarmth: sample.hearthWarmth,
      material: sample.material,
      beaconLit: sample.beaconLit,
      pressurized: sample.pressurized,
      emberBed: precomputed.emberBed,
      muffledStorm: precomputed.muffledStorm,
      stormCutoffHz: precomputed.stormCutoffHz,
      structureCreak: precomputed.structureCreak,
      beaconResonance: precomputed.beaconResonance,
      inOptionBWindow: precomputed.inOptionBWindow,
      airDensity: sample.airDensity,
    };
  }
  return {
    active,
    enclosure: sample.enclosure,
    hearthLit: sample.hearthLit,
    hearthWarmth: sample.hearthWarmth,
    material: sample.material,
    beaconLit: sample.beaconLit,
    pressurized: sample.pressurized,
    emberBed: 0,
    muffledStorm: 0,
    stormCutoffHz: 0,
    structureCreak: 0,
    beaconResonance: 0,
    inOptionBWindow: sample.inOptionBWindow,
    airDensity: sample.airDensity,
  };
}

export function formatAudioDirectorBuildersGateStatus(
  active: boolean,
  sample: Readonly<BuildersGateSample>,
  precomputed?: Readonly<BuildersGateTargets> | null,
): AudioDirectorBuildersGateStatus {
  if (precomputed) {
    return {
      active,
      phase: sample.phase,
      cabinPressurized: sample.cabinPressurized,
      airDensity: sample.airDensity,
      gateProximity: sample.gateProximity,
      railCharge: sample.railCharge,
      speedFactor: sample.speedFactor,
      orbitalHush: sample.orbitalHush,
      gateChoir: precomputed.gateChoir,
      orbitalCabinHush: precomputed.orbitalCabinHush,
      railResonance: precomputed.railResonance,
      railHz: precomputed.railHz,
      exteriorVacuumSilent: precomputed.exteriorVacuumSilent,
    };
  }
  return {
    active,
    phase: sample.phase,
    cabinPressurized: sample.cabinPressurized,
    airDensity: sample.airDensity,
    gateProximity: sample.gateProximity,
    railCharge: sample.railCharge,
    speedFactor: sample.speedFactor,
    orbitalHush: sample.orbitalHush,
    gateChoir: 0,
    orbitalCabinHush: 0,
    railResonance: 0,
    railHz: 0,
    exteriorVacuumSilent: sample.airDensity <= BUILDERS_GATE_VACUUM_DENSITY,
  };
}

export function formatAudioDirectorMaglevStatus(
  active: boolean,
  sample: Readonly<TransitMaglevSample>,
  precomputed?: Readonly<TransitMaglevTargets> | null,
): AudioDirectorMaglevStatus {
  if (precomputed) {
    return {
      active,
      lineMode: sample.lineMode,
      speedMps: sample.speedMps,
      braking: sample.braking,
      cabinPressurized: sample.cabinPressurized,
      airDensity: sample.airDensity,
      coilHum: precomputed.coilHum,
      coilHz: precomputed.coilHz,
      tubeWhoosh: precomputed.tubeWhoosh,
      rimWindShear: precomputed.rimWindShear,
      bulkheadRateHz: precomputed.bulkheadRateHz,
      brakeWhine: precomputed.brakeWhine,
    };
  }
  return {
    active,
    lineMode: sample.lineMode,
    speedMps: sample.speedMps,
    braking: sample.braking,
    cabinPressurized: sample.cabinPressurized,
    airDensity: sample.airDensity,
    coilHum: 0,
    coilHz: 0,
    tubeWhoosh: 0,
    rimWindShear: 0,
    bulkheadRateHz: 0,
    brakeWhine: 0,
  };
}

export function formatAudioDirectorSoaringWindStatus(
  active: boolean,
  sample: Readonly<SoaringWindSample>,
  precomputed?: Readonly<SoaringWindTargets> | null,
): AudioDirectorSoaringWindStatus {
  if (precomputed) {
    return {
      active,
      airspeedMps: sample.airspeedMps,
      altitudeM: sample.altitudeM,
      airDensity: sample.airDensity,
      effectiveDensity: precomputed.effectiveDensity,
      vacuumSilent: precomputed.vacuumSilent,
      thermalLift: sample.thermalLift,
      cloudMoisture: sample.cloudMoisture,
      bankRad: sample.bankRad,
      wingWhistle: precomputed.wingWhistle,
      wingWhistleHz: precomputed.wingWhistleHz,
      thermalSwell: precomputed.thermalSwell,
      cloudFlutter: precomputed.cloudFlutter,
    };
  }
  return {
    active,
    airspeedMps: sample.airspeedMps,
    altitudeM: sample.altitudeM,
    airDensity: sample.airDensity,
    effectiveDensity: 0,
    vacuumSilent: sample.airDensity <= SOARING_WIND_VACUUM_DENSITY,
    thermalLift: sample.thermalLift,
    cloudMoisture: sample.cloudMoisture,
    bankRad: sample.bankRad,
    wingWhistle: 0,
    wingWhistleHz: 0,
    thermalSwell: 0,
    cloudFlutter: 0,
  };
}

export function formatAudioDirectorExcavationStatus(
  active: boolean,
  sample: Readonly<ExcavationBedSample>,
  precomputed?: Readonly<ExcavationBedTargets> | null,
): AudioDirectorExcavationStatus {
  if (precomputed) {
    return {
      active,
      stratum: sample.stratum,
      digIntensity: sample.digIntensity,
      depthM: sample.depthM,
      airDensity: sample.airDensity,
      inVacuum: precomputed.inVacuum,
      surfaceCrunch: precomputed.surfaceCrunch,
      crunchHz: precomputed.crunchHz,
      airborneDust: precomputed.airborneDust,
      solidConduct: precomputed.solidConduct,
      alloyShimmer: precomputed.alloyShimmer,
    };
  }
  return {
    active,
    stratum: sample.stratum,
    digIntensity: sample.digIntensity,
    depthM: sample.depthM,
    airDensity: sample.airDensity,
    inVacuum: sample.airDensity <= EXCAVATION_BED_VACUUM_DENSITY,
    surfaceCrunch: 0,
    crunchHz: 0,
    airborneDust: 0,
    solidConduct: 0,
    alloyShimmer: 0,
  };
}

export function formatAudioDirectorCaveDripStatus(
  active: boolean,
  sample: Readonly<CaveDripSample>,
  precomputed?: Readonly<CaveDripTargets> | null,
): AudioDirectorCaveDripStatus {
  if (precomputed) {
    return {
      active,
      theme: sample.theme,
      enclosure: sample.enclosure,
      wetness: sample.wetness,
      depthM: sample.depthM,
      undercroft: sample.undercroft,
      airDensity: sample.airDensity,
      inOptionBWindow: sample.inOptionBWindow,
      vacuumSilent: precomputed.vacuumSilent,
      cavernDraft: precomputed.cavernDraft,
      dripRateHz: precomputed.dripRateHz,
      undercroftHum: precomputed.undercroftHum,
    };
  }
  return {
    active,
    theme: sample.theme,
    enclosure: sample.enclosure,
    wetness: sample.wetness,
    depthM: sample.depthM,
    undercroft: sample.undercroft,
    airDensity: sample.airDensity,
    inOptionBWindow: sample.inOptionBWindow,
    vacuumSilent: sample.airDensity <= CAVE_DRIP_VACUUM_DENSITY,
    cavernDraft: 0,
    dripRateHz: 0,
    undercroftHum: 0,
  };
}

export function formatAudioDirectorAuroraChoirStatus(
  active: boolean,
  sample: Readonly<AuroraChoirSample>,
  precomputed?: Readonly<AuroraChoirTargets> | null,
): AudioDirectorAuroraChoirStatus {
  if (precomputed) {
    return {
      active,
      mode: sample.mode,
      auroraIntensity: sample.auroraIntensity,
      eclipseDepth: sample.eclipseDepth,
      nightFactor: sample.nightFactor,
      altitudeM: sample.altitudeM,
      airDensity: sample.airDensity,
      wrecked: sample.wrecked,
      inOptionBWindow: sample.inOptionBWindow,
      vacuumSilent: precomputed.vacuumSilent,
      choirLevel: precomputed.choirLevel,
      whisperLevel: precomputed.whisperLevel,
      glintRateHz: precomputed.glintRateHz,
      windowTransmission: precomputed.windowTransmission,
    };
  }
  return {
    active,
    mode: sample.mode,
    auroraIntensity: sample.auroraIntensity,
    eclipseDepth: sample.eclipseDepth,
    nightFactor: sample.nightFactor,
    altitudeM: sample.altitudeM,
    airDensity: sample.airDensity,
    wrecked: sample.wrecked,
    inOptionBWindow: sample.inOptionBWindow,
    vacuumSilent: sample.wrecked || sample.airDensity <= AURORA_CHOIR_VACUUM_DENSITY,
    choirLevel: 0,
    whisperLevel: 0,
    glintRateHz: 0,
    windowTransmission: 0,
  };
}

export function formatAudioDirectorTidalEstuaryStatus(
  active: boolean,
  sample: Readonly<TidalEstuarySample>,
  precomputed?: Readonly<TidalEstuaryTargets> | null,
): AudioDirectorTidalEstuaryStatus {
  if (precomputed) {
    return {
      active,
      mode: sample.mode,
      wetlandPresence: sample.wetlandPresence,
      tideSurge: sample.tideSurge,
      windSpeedMps: sample.windSpeedMps,
      duskFactor: sample.duskFactor,
      airDensity: sample.airDensity,
      wrecked: sample.wrecked,
      inOptionBWindow: sample.inOptionBWindow,
      vacuumSilent: precomputed.vacuumSilent,
      optionBSilent: precomputed.optionBSilent,
      reedLevel: precomputed.reedLevel,
      tideLevel: precomputed.tideLevel,
      bubbleRateHz: precomputed.bubbleRateHz,
      callRateHz: precomputed.callRateHz,
    };
  }
  return {
    active,
    mode: sample.mode,
    wetlandPresence: sample.wetlandPresence,
    tideSurge: sample.tideSurge,
    windSpeedMps: sample.windSpeedMps,
    duskFactor: sample.duskFactor,
    airDensity: sample.airDensity,
    wrecked: sample.wrecked,
    inOptionBWindow: sample.inOptionBWindow,
    vacuumSilent: sample.wrecked || sample.airDensity <= TIDAL_ESTUARY_VACUUM_DENSITY,
    optionBSilent: sample.inOptionBWindow,
    reedLevel: 0,
    tideLevel: 0,
    bubbleRateHz: 0,
    callRateHz: 0,
  };
}

export function formatAudioDirectorRedwoodCanopyStatus(
  active: boolean,
  sample: Readonly<RedwoodCanopySample>,
  precomputed?: Readonly<RedwoodCanopyTargets> | null,
): AudioDirectorRedwoodCanopyStatus {
  if (precomputed) {
    return {
      active,
      mode: sample.mode,
      canopyDensity: sample.canopyDensity,
      mistMoisture: sample.mistMoisture,
      windSpeedMps: sample.windSpeedMps,
      duskFactor: sample.duskFactor,
      airDensity: sample.airDensity,
      wrecked: sample.wrecked,
      inOptionBWindow: sample.inOptionBWindow,
      vacuumSilent: precomputed.vacuumSilent,
      optionBSilent: precomputed.optionBSilent,
      needleLevel: precomputed.needleLevel,
      trunkLevel: precomputed.trunkLevel,
      dripRateHz: precomputed.dripRateHz,
      callRateHz: precomputed.callRateHz,
    };
  }
  return {
    active,
    mode: sample.mode,
    canopyDensity: sample.canopyDensity,
    mistMoisture: sample.mistMoisture,
    windSpeedMps: sample.windSpeedMps,
    duskFactor: sample.duskFactor,
    airDensity: sample.airDensity,
    wrecked: sample.wrecked,
    inOptionBWindow: sample.inOptionBWindow,
    vacuumSilent: sample.wrecked || sample.airDensity <= REDWOOD_CANOPY_VACUUM_DENSITY,
    optionBSilent: sample.inOptionBWindow,
    needleLevel: 0,
    trunkLevel: 0,
    dripRateHz: 0,
    callRateHz: 0,
  };
}

export function formatAudioDirectorObsidianSteppeStatus(
  active: boolean,
  sample: Readonly<ObsidianSteppeSample>,
  precomputed?: Readonly<ObsidianSteppeTargets> | null,
): AudioDirectorObsidianSteppeStatus {
  if (precomputed) {
    return {
      active,
      mode: sample.mode,
      steppePresence: sample.steppePresence,
      mineralDryness: sample.mineralDryness,
      windSpeedMps: sample.windSpeedMps,
      thermalShift: sample.thermalShift,
      airDensity: sample.airDensity,
      wrecked: sample.wrecked,
      inOptionBWindow: sample.inOptionBWindow,
      vacuumSilent: precomputed.vacuumSilent,
      optionBSilent: precomputed.optionBSilent,
      harpLevel: precomputed.harpLevel,
      humLevel: precomputed.humLevel,
      shardRateHz: precomputed.shardRateHz,
      columnRateHz: precomputed.columnRateHz,
    };
  }
  return {
    active,
    mode: sample.mode,
    steppePresence: sample.steppePresence,
    mineralDryness: sample.mineralDryness,
    windSpeedMps: sample.windSpeedMps,
    thermalShift: sample.thermalShift,
    airDensity: sample.airDensity,
    wrecked: sample.wrecked,
    inOptionBWindow: sample.inOptionBWindow,
    vacuumSilent: sample.wrecked || sample.airDensity <= OBSIDIAN_STEPPE_VACUUM_DENSITY,
    optionBSilent: sample.inOptionBWindow,
    harpLevel: 0,
    humLevel: 0,
    shardRateHz: 0,
    columnRateHz: 0,
  };
}

export function formatAudioDirectorCoralLagoonStatus(
  active: boolean,
  sample: Readonly<CoralLagoonSample>,
  precomputed?: Readonly<CoralLagoonTargets> | null,
): AudioDirectorCoralLagoonStatus {
  if (precomputed) {
    return {
      active,
      mode: sample.mode,
      lagoonPresence: sample.lagoonPresence,
      reefVitality: sample.reefVitality,
      windSpeedMps: sample.windSpeedMps,
      duskFactor: sample.duskFactor,
      airDensity: sample.airDensity,
      wrecked: sample.wrecked,
      inOptionBWindow: sample.inOptionBWindow,
      vacuumSilent: precomputed.vacuumSilent,
      optionBSilent: precomputed.optionBSilent,
      surfLevel: precomputed.surfLevel,
      swellLevel: precomputed.swellLevel,
      shrimpRateHz: precomputed.shrimpRateHz,
      bubbleRateHz: precomputed.bubbleRateHz,
    };
  }
  return {
    active,
    mode: sample.mode,
    lagoonPresence: sample.lagoonPresence,
    reefVitality: sample.reefVitality,
    windSpeedMps: sample.windSpeedMps,
    duskFactor: sample.duskFactor,
    airDensity: sample.airDensity,
    wrecked: sample.wrecked,
    inOptionBWindow: sample.inOptionBWindow,
    vacuumSilent: sample.wrecked || sample.airDensity <= CORAL_LAGOON_VACUUM_DENSITY,
    optionBSilent: sample.inOptionBWindow,
    surfLevel: 0,
    swellLevel: 0,
    shrimpRateHz: 0,
    bubbleRateHz: 0,
  };
}

export function formatAudioDirectorBiomeStatus(
  active: boolean,
  sample: Readonly<BiomeAmbienceSample>,
  precomputed?: Readonly<BiomeAmbienceTargets> | null,
): AudioDirectorBiomeStatus {
  if (precomputed) {
    return {
      active,
      coastalSurf: precomputed.coastalSurf,
      canopyRustle: precomputed.canopyRustle,
      alpineWind: precomputed.alpineWind,
      avianChorus: precomputed.avianChorus,
      cricketChorus: precomputed.cricketChorus,
      axialHum: precomputed.axialHum,
      inOptionBWindow: sample.inOptionBWindow,
      submerged: sample.submerged,
    };
  }
  return {
    active,
    coastalSurf: 0,
    canopyRustle: 0,
    alpineWind: 0,
    avianChorus: 0,
    cricketChorus: 0,
    axialHum: 0,
    inOptionBWindow: sample.inOptionBWindow,
    submerged: sample.submerged,
  };
}

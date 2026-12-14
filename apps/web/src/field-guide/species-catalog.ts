// Naturalist species types, canonical ring identity, and `@arcward/worldgen` catalog builder (#5987).
import { featureName } from '@arcward/address';
import { DEFAULT_WORLD_GENERATOR, floorMod, type Rgb, type RingSpec } from '@arcward/core';
import type { FaunaBehaviorState, FaunaSeasonQuarter } from '@arcward/sim';
import {
  type EcologicalRole,
  type FaunaBodyPlan,
  type FaunaSpecies,
  generateFaunaCatalog,
  generateTreeOfLife,
  type MorphologyDorsalOrnament,
  type MorphologyHeadProfile,
  type MorphologySurfaceMaterial,
  type TailTipKind,
} from '@arcward/worldgen';
import { sanitizeFieldGuideLabel } from './entries.ts';

export const FIELD_GUIDE_SPECIES_EVIDENCE_STORAGE_KEY = 'arcward.fieldguide.species-evidence.v1';
export const MAX_SPECIES_EVIDENCE_STORAGE_BYTES = 32_768;
export const MAX_SPECIES_EVIDENCE_RINGS = 16;
export const MAX_SPECIES_ENTRIES_PER_RING = 24;
export const MAX_SPECIES_EVIDENCE_PHOTOS = 4;
export const MAX_SPECIES_NOTES_LOG = 8;
export const MAX_SPECIES_LOCATIONS = 4;
export const DEFAULT_SPECIES_PHOTO_RANGE_M = 240;
export const DEFAULT_SPECIES_PHOTO_FOV_DEG = (1.2 * 180) / Math.PI;
export const DEFAULT_CALL_DEDUP_WINDOW_MS = 2_000;

export type SpeciesEvidenceStage = 'heard' | 'seen' | 'observed-feeding' | 'seasonal-return';

export interface CanonicalRingIdentity {
  readonly ringKey: string;
  readonly ringName: string;
  readonly generatorId: string;
  readonly ends: 'rim' | 'caps';
  readonly bands: number;
}

export interface NaturalistSpeciesProfile {
  readonly speciesId: number;
  readonly speciesKey: string;
  readonly lineageId: number;
  readonly name: string;
  readonly bodyPlan: FaunaBodyPlan;
  readonly surface: FaunaSpecies['surface'];
  readonly limbCount: 0 | 2 | 4 | 6 | 8;
  readonly bodyLengthM: number;
  readonly shoulderHeightM: number;
  readonly cruiseSpeedMps: number;
  readonly activityCycle: FaunaSpecies['activityCycle'];
  readonly diet: string;
  readonly preferredTemp: number;
  readonly preferredMoisture: number;
  readonly seasonPeak: number;
  readonly ecologySpeciesId: string | null;
  readonly baseRgb: Rgb;
  readonly accentRgb: Rgb;
  readonly patternKind: MorphologySurfaceMaterial['patternKind'];
  readonly biolumIntensity: number;
  readonly skullShape: MorphologyHeadProfile['skullShape'];
  readonly crestKind: MorphologyHeadProfile['crestKind'];
  readonly dorsalKind: MorphologyDorsalOrnament['kind'];
  readonly tailTipKind: TailTipKind;
  readonly callSignature: string;
  readonly distinguishingFeatures: string;
  readonly habitatHint: string;
  readonly supportsGrazingObservation: boolean;
  readonly documentedFacts: readonly string[];
}

export interface SpeciesCallCue {
  readonly kind: string;
  readonly direction: string;
  readonly distanceM: number | null;
  readonly caption: string;
  readonly tsMs: number;
}

export interface SpeciesPhotoEvidence {
  readonly id: string;
  readonly sector: string;
  readonly distanceM: number;
  readonly offsetDeg: number;
  readonly behaviorAtCapture: FaunaBehaviorState | null;
  readonly seasonQuarter: FaunaSeasonQuarter | null;
  readonly timeS: number;
  readonly thumbnailUrl: string | null;
  readonly caption: string;
  readonly tsMs: number;
}

export interface SpeciesFeedingEvidence {
  readonly confirmedBy: 'sim-graze-state';
  readonly location: string;
  readonly season: FaunaSeasonQuarter | null;
  readonly tsMs: number;
}

export interface SpeciesSeasonalReturnEvidence {
  readonly firstSeason: FaunaSeasonQuarter;
  readonly returnSeason: FaunaSeasonQuarter;
  readonly addedNote: string;
  readonly migrationStrength: number | null;
  readonly tsMs: number;
}

export interface SpeciesReturnWindowForecast {
  readonly source: 'upcoming-migration' | 'season-peak-estimate' | 'unavailable';
  readonly seasonQuarter: FaunaSeasonQuarter | null;
  readonly label: string;
  readonly startS: number | null;
  readonly endS: number | null;
  readonly reliable: boolean;
}

export interface UpcomingMigrationWindow {
  readonly kind: string;
  readonly startS: number;
  readonly endS: number;
  readonly strength?: number;
  readonly detail?: string;
}

export interface SpeciesEvidenceEntry {
  readonly id: string;
  readonly ringIdentity: CanonicalRingIdentity;
  readonly speciesId: number;
  readonly speciesKey: string;
  readonly name: string;
  readonly stages: {
    readonly heard: boolean;
    readonly seen: boolean;
    readonly observedFeeding: boolean;
    readonly seasonalReturn: boolean;
  };
  readonly heardCount: number;
  readonly seenCount: number;
  readonly lastCallCue: SpeciesCallCue | null;
  readonly observedBehaviors: readonly FaunaBehaviorState[];
  readonly feedingEvidence: SpeciesFeedingEvidence | null;
  readonly locations: readonly string[];
  readonly firstSeason: FaunaSeasonQuarter | null;
  readonly observedSeasons: readonly FaunaSeasonQuarter[];
  readonly seasonalReturn: SpeciesSeasonalReturnEvidence | null;
  readonly returnWindow: SpeciesReturnWindowForecast;
  readonly photos: readonly SpeciesPhotoEvidence[];
  readonly notes: readonly string[];
  readonly distinguishingFeatures: string;
  readonly gentleSuggestion: string;
  readonly updatedAtMs: number;
}

export interface UnresolvedAcousticLead {
  readonly caption: string;
  readonly kind: string;
  readonly direction: string;
  readonly candidateNames: readonly string[];
  readonly tsMs: number;
}

export interface SpeciesEvidenceStore {
  readonly v: 1;
  readonly entriesById: Readonly<Record<string, SpeciesEvidenceEntry>>;
  readonly ringOrder: readonly string[];
}

export interface SpeciesEvidenceState {
  readonly ringIdentity: CanonicalRingIdentity | null;
  readonly profiles: readonly NaturalistSpeciesProfile[];
  readonly selectedSpeciesKey: string | null;
  readonly currentSeasonQuarter: FaunaSeasonQuarter | null;
  readonly seasonPeriodGameS: number | null;
  readonly upcomingMigrations: readonly UpcomingMigrationWindow[];
  readonly unresolvedCallLead: UnresolvedAcousticLead | null;
  readonly recentCallDedupKeys: readonly string[];
  readonly store: SpeciesEvidenceStore;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const VALID_SEASONS = new Set<FaunaSeasonQuarter>([
  'spring-bloom',
  'summer-peak',
  'autumn-drift',
  'winter-refuge',
]);

export function normalizeSeasonQuarter(raw: unknown): FaunaSeasonQuarter | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim().toLowerCase();
  if (VALID_SEASONS.has(s as FaunaSeasonQuarter)) return s as FaunaSeasonQuarter;
  if (s === 'spring') return 'spring-bloom';
  if (s === 'summer') return 'summer-peak';
  if (s === 'autumn' || s === 'fall') return 'autumn-drift';
  if (s === 'winter') return 'winter-refuge';
  return null;
}

export function seasonQuarterFromPhaseDeg(deg: number): FaunaSeasonQuarter {
  const norm = ((deg % 360) + 360) % 360;
  if (norm < 90) return 'spring-bloom';
  if (norm < 180) return 'summer-peak';
  if (norm < 270) return 'autumn-drift';
  return 'winter-refuge';
}

export function seasonQuarterFromFraction(frac: number): FaunaSeasonQuarter {
  return seasonQuarterFromPhaseDeg(floorMod(frac, 1) * 360);
}

/** Resolves canonical ring identity so identically named rings keep isolated records. */
export function resolveCanonicalRingIdentity(
  spec: RingSpec | null | undefined,
  explicitRingKey?: string | null,
): CanonicalRingIdentity | null {
  if (!spec || typeof spec !== 'object') return null;
  const rawGen = typeof spec.generator === 'string' ? spec.generator.trim().toLowerCase() : '';
  const generatorId =
    sanitizeFieldGuideLabel(rawGen || DEFAULT_WORLD_GENERATOR, 64) || DEFAULT_WORLD_GENERATOR;
  const ringName = sanitizeFieldGuideLabel(spec.name, 64) || 'unnamed-ring';
  const ends: 'rim' | 'caps' = spec.ends === 'caps' ? 'caps' : 'rim';
  const bands =
    typeof spec.bands === 'number' && Number.isFinite(spec.bands) && spec.bands >= 1
      ? Math.round(spec.bands)
      : 1;
  const providedKey = sanitizeFieldGuideLabel(explicitRingKey ?? '', 128);
  const seedHex = typeof spec.seed === 'bigint' ? spec.seed.toString(16) : String(spec.seed ?? 0);
  const fallbackKey = `${spec.gen}:${seedHex}:${spec.ringClass}:${ends}:${bands}:${generatorId}`;
  return { ringKey: providedKey || fallbackKey, ringName, generatorId, ends, bands };
}

export function makeSpeciesEntryId(ringKey: string, speciesKey: string): string {
  return `${ringKey}::${speciesKey}`;
}

function dietForRole(role: EcologicalRole | undefined, plan: FaunaBodyPlan): string {
  if (role === 'predator') return 'predator';
  if (role === 'scavenger') return 'scavenger';
  if (role === 'decomposer') return 'decomposer';
  if (role === 'producer') return 'autotroph';
  if (
    role === 'grazer' ||
    role === 'browser' ||
    role === 'pollinator' ||
    role === 'filter-feeder'
  ) {
    return 'herbivore';
  }
  if (plan === 'construct') return 'solar construct';
  if (plan === 'burrower') return 'detritivore';
  if (plan === 'glider') return 'omnivore';
  return 'herbivore';
}

function callSignatureForSpecies(sp: FaunaSpecies): string {
  const idx = sp.nameSeed >>> 0;
  if (sp.bodyPlan === 'grazer') {
    const notes = ['two-note reed whistle', 'low chest trill', 'soft brassy bellows'];
    return `${sp.activityCycle} ${notes[idx % notes.length] ?? 'two-note reed whistle'}`;
  }
  if (sp.bodyPlan === 'glider') return `${sp.activityCycle} whistling glide-pip`;
  if (sp.bodyPlan === 'shoaler') return `${sp.activityCycle} surface ripple click`;
  if (sp.bodyPlan === 'burrower') return `${sp.activityCycle} hollow soil chirp`;
  return 'resonant ceramic chime';
}

function habitatHintForSpecies(sp: FaunaSpecies): string {
  const moist =
    sp.preferredMoisture >= 0.6
      ? 'reeds & shallow shore'
      : sp.preferredMoisture <= 0.3
        ? 'dry terraces & gravel'
        : 'grassland & stream edges';
  if (sp.bodyPlan === 'shoaler') return 'Inland seas & flooded basins';
  if (sp.bodyPlan === 'glider') return `Thermals & canopy above ${moist}`;
  if (sp.bodyPlan === 'burrower') return `Root shelves & ${moist}`;
  if (sp.bodyPlan === 'construct') return 'Foundation maintenance lines';
  return `Open downs, ${moist}`;
}

/** Builds real simulation species profiles from `@arcward/worldgen` catalog & morphology. */
export function buildNaturalistSpeciesCatalog(
  spec: RingSpec | null | undefined,
): readonly NaturalistSpeciesProfile[] {
  if (!spec || typeof spec !== 'object') return [];
  let catalogSpecies: readonly FaunaSpecies[] = [];
  let roleByEcoId = new Map<string, EcologicalRole>();
  try {
    catalogSpecies = generateFaunaCatalog(spec).species;
    const tol = generateTreeOfLife(spec);
    roleByEcoId = new Map(tol.species.map((s) => [s.id, s.role]));
  } catch {
    return [];
  }
  return catalogSpecies.map((sp) => {
    let name: string;
    try {
      name = featureName('fauna', sp.nameSeed >>> 0);
    } catch {
      name = `Species ${sp.id + 1}`;
    }
    const role = sp.ecologySpeciesId ? roleByEcoId.get(sp.ecologySpeciesId) : undefined;
    const diet = dietForRole(role, sp.bodyPlan);
    const skull = sp.morphology.headProfile.skullShape;
    const crest =
      sp.morphology.headProfile.crestKind !== 'none'
        ? `${sp.morphology.headProfile.crestKind} crest`
        : 'smooth crown';
    const dorsal =
      sp.morphology.dorsalOrnament.kind !== 'none'
        ? `${sp.morphology.dorsalOrnament.kind} ridge`
        : `${sp.morphology.surfaceMaterial.patternKind} ${sp.surface}`;
    const distinguishingFeatures = `${sp.limbCount}-limbed ${sp.bodyPlan} (${sp.bodyLengthM.toFixed(1)} m long, ${sp.shoulderHeightM.toFixed(1)} m shoulder), ${skull} head with ${crest}, ${dorsal}, ${sp.morphology.spineProfile.tailTipKind} tail`;
    return {
      speciesId: sp.id,
      speciesKey: sp.speciesKey,
      lineageId: sp.lineageId,
      name,
      bodyPlan: sp.bodyPlan,
      surface: sp.surface,
      limbCount: sp.limbCount,
      bodyLengthM: sp.bodyLengthM,
      shoulderHeightM: sp.shoulderHeightM,
      cruiseSpeedMps: sp.cruiseSpeedMps,
      activityCycle: sp.activityCycle,
      diet,
      preferredTemp: sp.preferredTemp,
      preferredMoisture: sp.preferredMoisture,
      seasonPeak: sp.seasonPeak,
      ecologySpeciesId: sp.ecologySpeciesId,
      baseRgb: sp.baseRgb,
      accentRgb: sp.accentRgb,
      patternKind: sp.morphology.surfaceMaterial.patternKind,
      biolumIntensity: sp.morphology.surfaceMaterial.biolumIntensity,
      skullShape: skull,
      crestKind: sp.morphology.headProfile.crestKind,
      dorsalKind: sp.morphology.dorsalOrnament.kind,
      tailTipKind: sp.morphology.spineProfile.tailTipKind,
      callSignature: callSignatureForSpecies(sp),
      distinguishingFeatures,
      habitatHint: habitatHintForSpecies(sp),
      supportsGrazingObservation: sp.bodyPlan === 'grazer',
      documentedFacts: [
        'Identity: FaunaCatalog speciesKey + lineageId + featureName(fauna, nameSeed)',
        sp.bodyPlan === 'grazer'
          ? 'Feeding: FaunaCreatureBuffer behavior === "graze" (FAUNA_BEHAVIOR_ID.graze)'
          : `Behaviour: FaunaCreatureBuffer dominantBehavior (${sp.bodyPlan})`,
        'Calls: arcward:fauna-call + AUDIO_CAPTIONS_CUE_EVENT (no audio required)',
        sp.ecologySpeciesId
          ? 'Seasons: arcward:ecology SeasonCycle + #5990 migrationProvider forecasts'
          : 'Seasons: FaunaSpecies.seasonPeak + arcward:ecology quarter shifts',
      ],
    };
  });
}

/** Picks the focal generated species with reliable calls and observable behaviour (prefers grazers). */
export function selectPrimaryNaturalistSpecies(
  profiles: readonly NaturalistSpeciesProfile[],
): NaturalistSpeciesProfile | null {
  return (
    profiles.find((p) => p.bodyPlan === 'grazer' && p.ecologySpeciesId !== null) ??
    profiles.find((p) => p.bodyPlan === 'grazer') ??
    profiles[0] ??
    null
  );
}

/** Computes seasonal return window strictly from real `#5990` forecasts or deterministic peak data. */
export function computeSpeciesReturnWindow(
  profile: NaturalistSpeciesProfile,
  currentSeason: FaunaSeasonQuarter | null,
  upcomingMigrations: readonly UpcomingMigrationWindow[],
  seasonPeriodGameS: number | null,
): SpeciesReturnWindowForecast {
  const ecoId = profile.ecologySpeciesId?.toLowerCase();
  for (const ev of upcomingMigrations) {
    if (ev.kind !== 'migration' || !Number.isFinite(ev.startS) || !Number.isFinite(ev.endS)) {
      continue;
    }
    const detail = (ev.detail ?? '').trim().toLowerCase();
    if (ecoId && detail && detail !== ecoId && detail !== profile.speciesKey.toLowerCase()) {
      continue;
    }
    if (!detail && !ecoId) continue;
    const durMin = Math.max(1, Math.round((ev.endS - ev.startS) / 60));
    return {
      source: 'upcoming-migration',
      seasonQuarter: currentSeason,
      label: `Confirmed #5990 migration forecast window (~${durMin} min span${detail ? ` · ${detail}` : ''}).`,
      startS: ev.startS,
      endS: ev.endS,
      reliable: true,
    };
  }
  if (currentSeason !== null && seasonPeriodGameS !== null && seasonPeriodGameS > 0) {
    const peakQuarter = seasonQuarterFromFraction(profile.seasonPeak);
    return {
      source: 'season-peak-estimate',
      seasonQuarter: peakQuarter,
      label: `Estimated peak during ${peakQuarter} (cycle ${Math.round(seasonPeriodGameS / 60)} min; awaiting local #5990 ecology grid forecast).`,
      startS: null,
      endS: null,
      reliable: false,
    };
  }
  return {
    source: 'unavailable',
    seasonQuarter: null,
    label: 'Seasonal return window unavailable (missing ecology or seasonal forecast data).',
    startS: null,
    endS: null,
    reliable: false,
  };
}

export function buildGentleSuggestion(
  profile: NaturalistSpeciesProfile,
  stages: SpeciesEvidenceEntry['stages'],
  returnWindow: SpeciesReturnWindowForecast,
): string {
  if (!stages.heard && !stages.seen) {
    return `Listen quietly or enable captions near ${profile.habitatHint.toLowerCase()}, then photograph an unoccluded individual in frame.`;
  }
  if (!stages.seen) {
    return `Call response heard (${profile.callSignature}); frame a clear, unoccluded sighting in photo mode to confirm the species.`;
  }
  if (!stages.observedFeeding && profile.supportsGrazingObservation) {
    return 'Watch calm herds at standoff without startling them to catch authentic grazing behaviour.';
  }
  if (!stages.seasonalReturn) {
    if (returnWindow.source === 'upcoming-migration' && returnWindow.label) {
      return `Return during the next season turn: ${returnWindow.label}`;
    }
    if (returnWindow.seasonQuarter) {
      return `Revisit in ${returnWindow.seasonQuarter} to compare seasonal movement and feeding habits.`;
    }
    return 'Revisit in another season once ecology seasonal data is available.';
  }
  return 'Field record complete for this season cycle; revisit anytime to log fresh photographs.';
}

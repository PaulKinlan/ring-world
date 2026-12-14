// Bounded localStorage persistence, prototype-safe sanitization, and `#5983` read-only summary (#5987).
import type { RingSpec } from '@arcward/core';
import type { FaunaBehaviorState, FaunaSeasonQuarter } from '@arcward/sim';
import { sanitizeFieldGuideLabel } from './entries.ts';
import {
  buildGentleSuggestion,
  buildNaturalistSpeciesCatalog,
  computeSpeciesReturnWindow,
  FIELD_GUIDE_SPECIES_EVIDENCE_STORAGE_KEY,
  MAX_SPECIES_ENTRIES_PER_RING,
  MAX_SPECIES_EVIDENCE_PHOTOS,
  MAX_SPECIES_EVIDENCE_RINGS,
  MAX_SPECIES_EVIDENCE_STORAGE_BYTES,
  MAX_SPECIES_LOCATIONS,
  MAX_SPECIES_NOTES_LOG,
  makeSpeciesEntryId,
  normalizeSeasonQuarter,
  resolveCanonicalRingIdentity,
  type SpeciesCallCue,
  type SpeciesEvidenceEntry,
  type SpeciesEvidenceState,
  type SpeciesEvidenceStore,
  type SpeciesFeedingEvidence,
  type SpeciesPhotoEvidence,
  type SpeciesReturnWindowForecast,
  type SpeciesSeasonalReturnEvidence,
  type StorageLike,
  seasonQuarterFromPhaseDeg,
  selectPrimaryNaturalistSpecies,
  type UpcomingMigrationWindow,
} from './species-catalog.ts';

export const VALID_FAUNA_BEHAVIORS = new Set<FaunaBehaviorState>([
  'graze',
  'roam',
  'flee',
  'curious',
  'roost',
  'swim',
  'glide',
  'burrow',
  'patrol',
]);

function readOwn(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function asObj(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  return raw as Record<string, unknown>;
}

function finiteOrNull(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

export function sanitizeThumbnailUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 1024) return null;
  return /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(trimmed) ? trimmed : null;
}

function emptyStore(): SpeciesEvidenceStore {
  return { v: 1, entriesById: {}, ringOrder: [] };
}

function sanitizeEntry(raw: unknown): SpeciesEvidenceEntry | null {
  const rec = asObj(raw);
  if (!rec) return null;
  const id = sanitizeFieldGuideLabel(readOwn(rec, 'id'), 192);
  const ringObj = asObj(readOwn(rec, 'ringIdentity'));
  if (!id || !ringObj) return null;
  const ringKey = sanitizeFieldGuideLabel(readOwn(ringObj, 'ringKey'), 128);
  const ringName = sanitizeFieldGuideLabel(readOwn(ringObj, 'ringName'), 64);
  const generatorId = sanitizeFieldGuideLabel(readOwn(ringObj, 'generatorId'), 64);
  const speciesId = finiteOrNull(readOwn(rec, 'speciesId'));
  const speciesKey = sanitizeFieldGuideLabel(readOwn(rec, 'speciesKey'), 64);
  const name = sanitizeFieldGuideLabel(readOwn(rec, 'name'), 80);
  const stagesObj = asObj(readOwn(rec, 'stages'));
  if (
    !ringKey ||
    !ringName ||
    !generatorId ||
    speciesId === null ||
    !speciesKey ||
    !name ||
    !stagesObj
  ) {
    return null;
  }
  const ends = readOwn(ringObj, 'ends') === 'caps' ? 'caps' : 'rim';
  const rawBands = finiteOrNull(readOwn(ringObj, 'bands'));
  const bands = rawBands !== null && rawBands >= 1 ? Math.round(rawBands) : 1;

  const observedBehaviors: FaunaBehaviorState[] = [];
  const rawBeh = readOwn(rec, 'observedBehaviors');
  if (Array.isArray(rawBeh)) {
    for (const b of rawBeh) {
      if (
        typeof b === 'string' &&
        VALID_FAUNA_BEHAVIORS.has(b as FaunaBehaviorState) &&
        !observedBehaviors.includes(b as FaunaBehaviorState)
      ) {
        observedBehaviors.push(b as FaunaBehaviorState);
      }
    }
  }
  const locations: string[] = [];
  const rawLocs = readOwn(rec, 'locations');
  if (Array.isArray(rawLocs)) {
    for (const loc of rawLocs) {
      const clean = sanitizeFieldGuideLabel(loc, 96);
      if (clean && !locations.includes(clean)) locations.push(clean);
      if (locations.length >= MAX_SPECIES_LOCATIONS) break;
    }
  }
  const observedSeasons: FaunaSeasonQuarter[] = [];
  const rawSeasons = readOwn(rec, 'observedSeasons');
  if (Array.isArray(rawSeasons)) {
    for (const s of rawSeasons) {
      const q = normalizeSeasonQuarter(s);
      if (q && !observedSeasons.includes(q)) observedSeasons.push(q);
    }
  }
  const photos: SpeciesPhotoEvidence[] = [];
  const rawPhotos = readOwn(rec, 'photos');
  if (Array.isArray(rawPhotos)) {
    for (const p of rawPhotos) {
      const pr = asObj(p);
      if (!pr) continue;
      const pid = sanitizeFieldGuideLabel(readOwn(pr, 'id'), 96);
      const sector = sanitizeFieldGuideLabel(readOwn(pr, 'sector'), 64);
      const dist = finiteOrNull(readOwn(pr, 'distanceM'));
      const off = finiteOrNull(readOwn(pr, 'offsetDeg'));
      const timeS = finiteOrNull(readOwn(pr, 'timeS'));
      const tsMs = finiteOrNull(readOwn(pr, 'tsMs'));
      const caption = sanitizeFieldGuideLabel(readOwn(pr, 'caption'), 140);
      if (
        !pid ||
        !sector ||
        dist === null ||
        off === null ||
        timeS === null ||
        tsMs === null ||
        !caption
      )
        continue;
      const bCap = readOwn(pr, 'behaviorAtCapture');
      photos.push({
        id: pid,
        sector,
        distanceM: dist,
        offsetDeg: off,
        behaviorAtCapture:
          typeof bCap === 'string' && VALID_FAUNA_BEHAVIORS.has(bCap as FaunaBehaviorState)
            ? (bCap as FaunaBehaviorState)
            : null,
        seasonQuarter: normalizeSeasonQuarter(readOwn(pr, 'seasonQuarter')),
        timeS,
        thumbnailUrl: sanitizeThumbnailUrl(readOwn(pr, 'thumbnailUrl')),
        caption,
        tsMs,
      });
      if (photos.length >= MAX_SPECIES_EVIDENCE_PHOTOS) break;
    }
  }
  const notes: string[] = [];
  const rawNotes = readOwn(rec, 'notes');
  if (Array.isArray(rawNotes)) {
    for (const n of rawNotes) {
      const clean = sanitizeFieldGuideLabel(n, 160);
      if (clean) notes.push(clean);
      if (notes.length >= MAX_SPECIES_NOTES_LOG) break;
    }
  }

  const callObj = asObj(readOwn(rec, 'lastCallCue'));
  const lastCallCue: SpeciesCallCue | null = callObj
    ? {
        kind: sanitizeFieldGuideLabel(readOwn(callObj, 'kind'), 32) || 'call',
        direction: sanitizeFieldGuideLabel(readOwn(callObj, 'direction'), 32) || 'nearby',
        distanceM: finiteOrNull(readOwn(callObj, 'distanceM')),
        caption: sanitizeFieldGuideLabel(readOwn(callObj, 'caption'), 140) || 'Call heard nearby.',
        tsMs: finiteOrNull(readOwn(callObj, 'tsMs')) ?? 0,
      }
    : null;
  const feedObj = asObj(readOwn(rec, 'feedingEvidence'));
  const feedingEvidence: SpeciesFeedingEvidence | null =
    feedObj && readOwn(feedObj, 'confirmedBy') === 'sim-graze-state'
      ? {
          confirmedBy: 'sim-graze-state',
          location: sanitizeFieldGuideLabel(readOwn(feedObj, 'location'), 96) || 'observed habitat',
          season: normalizeSeasonQuarter(readOwn(feedObj, 'season')),
          tsMs: finiteOrNull(readOwn(feedObj, 'tsMs')) ?? 0,
        }
      : null;
  const retObj = asObj(readOwn(rec, 'seasonalReturn'));
  const fS = retObj ? normalizeSeasonQuarter(readOwn(retObj, 'firstSeason')) : null;
  const rS = retObj ? normalizeSeasonQuarter(readOwn(retObj, 'returnSeason')) : null;
  const seasonalReturn: SpeciesSeasonalReturnEvidence | null =
    retObj && fS && rS
      ? {
          firstSeason: fS,
          returnSeason: rS,
          addedNote:
            sanitizeFieldGuideLabel(readOwn(retObj, 'addedNote'), 160) ||
            'Returned in turned season.',
          migrationStrength: finiteOrNull(readOwn(retObj, 'migrationStrength')),
          tsMs: finiteOrNull(readOwn(retObj, 'tsMs')) ?? 0,
        }
      : null;
  const winObj = asObj(readOwn(rec, 'returnWindow'));
  const rawWinSource = winObj ? readOwn(winObj, 'source') : undefined;
  const winSource: SpeciesReturnWindowForecast['source'] =
    rawWinSource === 'upcoming-migration' || rawWinSource === 'season-peak-estimate'
      ? rawWinSource
      : 'unavailable';

  return {
    id,
    ringIdentity: { ringKey, ringName, generatorId, ends, bands },
    speciesId: Math.max(0, Math.floor(speciesId)),
    speciesKey,
    name,
    stages: {
      heard: readOwn(stagesObj, 'heard') === true,
      seen: readOwn(stagesObj, 'seen') === true,
      observedFeeding: readOwn(stagesObj, 'observedFeeding') === true && feedingEvidence !== null,
      seasonalReturn: readOwn(stagesObj, 'seasonalReturn') === true && seasonalReturn !== null,
    },
    heardCount: Math.max(0, Math.floor(finiteOrNull(readOwn(rec, 'heardCount')) ?? 0)),
    seenCount: Math.max(0, Math.floor(finiteOrNull(readOwn(rec, 'seenCount')) ?? 0)),
    lastCallCue,
    observedBehaviors,
    feedingEvidence,
    locations,
    firstSeason: normalizeSeasonQuarter(readOwn(rec, 'firstSeason')),
    observedSeasons,
    seasonalReturn,
    returnWindow: {
      source: winSource,
      seasonQuarter: winObj ? normalizeSeasonQuarter(readOwn(winObj, 'seasonQuarter')) : null,
      label:
        (winObj ? sanitizeFieldGuideLabel(readOwn(winObj, 'label'), 160) : '') ||
        'Seasonal return window unavailable (missing ecology or seasonal forecast data).',
      startS: winObj ? finiteOrNull(readOwn(winObj, 'startS')) : null,
      endS: winObj ? finiteOrNull(readOwn(winObj, 'endS')) : null,
      reliable: winObj ? readOwn(winObj, 'reliable') === true : false,
    },
    photos,
    notes,
    distinguishingFeatures:
      sanitizeFieldGuideLabel(readOwn(rec, 'distinguishingFeatures'), 180) || '',
    gentleSuggestion: sanitizeFieldGuideLabel(readOwn(rec, 'gentleSuggestion'), 180) || '',
    updatedAtMs: finiteOrNull(readOwn(rec, 'updatedAtMs')) ?? 0,
  };
}

/** Loads persisted naturalist species evidence safely from `localStorage` (respects blocked storage). */
export function loadSpeciesEvidenceStore(storage?: StorageLike | null): SpeciesEvidenceStore {
  if (!storage || typeof storage.getItem !== 'function') return emptyStore();
  try {
    const raw = storage.getItem(FIELD_GUIDE_SPECIES_EVIDENCE_STORAGE_KEY);
    if (!raw || raw.length > MAX_SPECIES_EVIDENCE_STORAGE_BYTES) return emptyStore();
    const parsed = asObj(JSON.parse(raw));
    const rawEntries = parsed ? asObj(readOwn(parsed, 'entriesById')) : null;
    if (!rawEntries) return emptyStore();
    const entriesById: Record<string, SpeciesEvidenceEntry> = {};
    const ringsSeen = new Set<string>();
    for (const [k, v] of Object.entries(rawEntries)) {
      const clean = sanitizeEntry(v);
      if (!clean || clean.id !== k) continue;
      entriesById[k] = clean;
      ringsSeen.add(clean.ringIdentity.ringKey);
    }
    const rawOrder = parsed ? readOwn(parsed, 'ringOrder') : null;
    const ringOrder: string[] = [];
    if (Array.isArray(rawOrder)) {
      for (const rk of rawOrder) {
        const cleanRk = sanitizeFieldGuideLabel(rk, 128);
        if (cleanRk && ringsSeen.has(cleanRk) && !ringOrder.includes(cleanRk))
          ringOrder.push(cleanRk);
      }
    }
    for (const rk of ringsSeen) {
      if (!ringOrder.includes(rk)) ringOrder.push(rk);
    }
    return { v: 1, entriesById, ringOrder: ringOrder.slice(-MAX_SPECIES_EVIDENCE_RINGS) };
  } catch {
    return emptyStore();
  }
}

function pruneStoreForBudget(store: SpeciesEvidenceStore): SpeciesEvidenceStore {
  const allowedRings = new Set(store.ringOrder.slice(-MAX_SPECIES_EVIDENCE_RINGS));
  const perRingCounts = new Map<string, number>();
  const entriesById: Record<string, SpeciesEvidenceEntry> = {};
  const sorted = Object.values(store.entriesById).sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  for (const e of sorted) {
    const rk = e.ringIdentity.ringKey;
    if (!allowedRings.has(rk)) continue;
    const count = perRingCounts.get(rk) ?? 0;
    if (count >= MAX_SPECIES_ENTRIES_PER_RING) continue;
    perRingCounts.set(rk, count + 1);
    entriesById[e.id] = e;
  }
  return {
    v: 1,
    entriesById,
    ringOrder: store.ringOrder.filter(
      (rk) => allowedRings.has(rk) && (perRingCounts.get(rk) ?? 0) > 0,
    ),
  };
}

export function saveSpeciesEvidenceStore(
  storage: StorageLike | null | undefined,
  store: SpeciesEvidenceStore,
): boolean {
  if (!storage || typeof storage.setItem !== 'function') return false;
  try {
    let trimmed = pruneStoreForBudget(store);
    let json = JSON.stringify(trimmed);
    while (json.length > MAX_SPECIES_EVIDENCE_STORAGE_BYTES && trimmed.ringOrder.length > 1) {
      const dropRing = trimmed.ringOrder[0];
      const nextEntries: Record<string, SpeciesEvidenceEntry> = {};
      for (const [id, entry] of Object.entries(trimmed.entriesById)) {
        if (entry.ringIdentity.ringKey !== dropRing) nextEntries[id] = entry;
      }
      trimmed = { v: 1, entriesById: nextEntries, ringOrder: trimmed.ringOrder.slice(1) };
      json = JSON.stringify(trimmed);
    }
    if (json.length > MAX_SPECIES_EVIDENCE_STORAGE_BYTES) return false;
    storage.setItem(FIELD_GUIDE_SPECIES_EVIDENCE_STORAGE_KEY, json);
    return true;
  } catch {
    return false;
  }
}

export interface FieldGuideNaturalistLinkSummary {
  readonly entries: readonly SpeciesEvidenceEntry[];
  readonly totalObservedSpecies: number;
  readonly completedSpeciesCount: number;
}

/** Read-only selector enabling `#5983` personal exploration history to link to saved species records. */
export function getFieldGuideNaturalistSummary(
  storage?: StorageLike | null,
  ringKey?: string | null,
): FieldGuideNaturalistLinkSummary {
  const store = loadSpeciesEvidenceStore(storage);
  const all = Object.values(store.entriesById);
  const entries = ringKey ? all.filter((e) => e.ringIdentity.ringKey === ringKey) : all;
  entries.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  const completedSpeciesCount = entries.filter(
    (e) =>
      e.stages.heard &&
      e.stages.seen &&
      (e.stages.observedFeeding || e.observedBehaviors.length > 0) &&
      e.stages.seasonalReturn,
  ).length;
  return { entries, totalObservedSpecies: entries.length, completedSpeciesCount };
}

export function createInitialSpeciesEvidenceState(
  spec: RingSpec | null | undefined,
  explicitRingKey?: string | null,
  storage?: StorageLike | null,
): SpeciesEvidenceState {
  const ringIdentity = resolveCanonicalRingIdentity(spec, explicitRingKey);
  const profiles = buildNaturalistSpeciesCatalog(spec);
  const primary = selectPrimaryNaturalistSpecies(profiles);
  return {
    ringIdentity,
    profiles,
    selectedSpeciesKey: primary?.speciesKey ?? null,
    currentSeasonQuarter: null,
    seasonPeriodGameS: null,
    upcomingMigrations: [],
    unresolvedCallLead: null,
    recentCallDedupKeys: [],
    store: loadSpeciesEvidenceStore(storage),
  };
}

export function syncSpeciesEvidenceRingContext(
  state: SpeciesEvidenceState,
  spec: RingSpec | null | undefined,
  explicitRingKey?: string | null,
): SpeciesEvidenceState {
  const nextIdentity = resolveCanonicalRingIdentity(spec, explicitRingKey);
  if (
    nextIdentity?.ringKey === state.ringIdentity?.ringKey &&
    nextIdentity?.generatorId === state.ringIdentity?.generatorId
  ) {
    return state;
  }
  const profiles = buildNaturalistSpeciesCatalog(spec);
  const primary = selectPrimaryNaturalistSpecies(profiles);
  return {
    ...state,
    ringIdentity: nextIdentity,
    profiles,
    selectedSpeciesKey: primary?.speciesKey ?? null,
    currentSeasonQuarter: null,
    seasonPeriodGameS: null,
    upcomingMigrations: [],
    unresolvedCallLead: null,
    recentCallDedupKeys: [],
  };
}

/** Updates current ecology/season state & upcoming `#5990` migrations without inventing fake dates. */
export function updateSpeciesEcologyContext(
  state: SpeciesEvidenceState,
  input: {
    readonly ringKey?: string | null;
    readonly seasonQuarter?: FaunaSeasonQuarter | null;
    readonly seasonPhaseDeg?: number | null;
    readonly seasonPeriodGameS?: number | null;
    readonly upcomingMigrations?: readonly UpcomingMigrationWindow[];
  },
): SpeciesEvidenceState {
  if (input.ringKey && state.ringIdentity && input.ringKey !== state.ringIdentity.ringKey) {
    return state;
  }
  const quarter =
    normalizeSeasonQuarter(input.seasonQuarter) ??
    (typeof input.seasonPhaseDeg === 'number' && Number.isFinite(input.seasonPhaseDeg)
      ? seasonQuarterFromPhaseDeg(input.seasonPhaseDeg)
      : state.currentSeasonQuarter);
  const periodS =
    typeof input.seasonPeriodGameS === 'number' &&
    Number.isFinite(input.seasonPeriodGameS) &&
    input.seasonPeriodGameS > 0
      ? input.seasonPeriodGameS
      : state.seasonPeriodGameS;
  const migrations = Array.isArray(input.upcomingMigrations)
    ? input.upcomingMigrations.slice(0, 16)
    : state.upcomingMigrations;

  let nextState: SpeciesEvidenceState = {
    ...state,
    currentSeasonQuarter: quarter,
    seasonPeriodGameS: periodS,
    upcomingMigrations: migrations,
  };
  if (state.ringIdentity) {
    let changed = false;
    const nextEntries = { ...nextState.store.entriesById };
    for (const profile of nextState.profiles) {
      const id = makeSpeciesEntryId(state.ringIdentity.ringKey, profile.speciesKey);
      const existing = nextEntries[id];
      if (!existing) continue;
      const win = computeSpeciesReturnWindow(profile, quarter, migrations, periodS);
      if (
        win.label !== existing.returnWindow.label ||
        win.source !== existing.returnWindow.source
      ) {
        changed = true;
        nextEntries[id] = {
          ...existing,
          returnWindow: win,
          gentleSuggestion: buildGentleSuggestion(profile, existing.stages, win),
        };
      }
    }
    if (changed) {
      nextState = { ...nextState, store: { ...nextState.store, entriesById: nextEntries } };
    }
  }
  return nextState;
}

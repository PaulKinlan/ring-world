// Pure, zero-DOM naturalist evidence reducers for `?flags=field-guide` (#5987).
import type { FaunaBehaviorState, FaunaSeasonQuarter } from '@arcward/sim';
import { sanitizeFieldGuideLabel } from './entries.ts';
import {
  buildGentleSuggestion,
  type CanonicalRingIdentity,
  computeSpeciesReturnWindow,
  DEFAULT_CALL_DEDUP_WINDOW_MS,
  MAX_SPECIES_EVIDENCE_PHOTOS,
  MAX_SPECIES_EVIDENCE_RINGS,
  MAX_SPECIES_LOCATIONS,
  MAX_SPECIES_NOTES_LOG,
  makeSpeciesEntryId,
  type NaturalistSpeciesProfile,
  type SpeciesEvidenceEntry,
  type SpeciesEvidenceState,
  type SpeciesPhotoEvidence,
} from './species-catalog.ts';
import {
  type PhotoFramingCameraInput,
  type PhotoFramingSubjectInput,
  type PhotoVisibilityReason,
  resolveSpeciesProfileRef,
  selectFramedPhotoSubject,
} from './species-photo.ts';
import { sanitizeThumbnailUrl, VALID_FAUNA_BEHAVIORS } from './species-storage.ts';

export * from './species-catalog.ts';
export * from './species-photo.ts';
export * from './species-storage.ts';

function finiteOrNull(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function appendLimited<T>(list: readonly T[], item: T, maxLen: number): readonly T[] {
  const next = [...list, item];
  return next.length > maxLen ? next.slice(next.length - maxLen) : next;
}

function appendLocation(
  locations: readonly string[],
  loc: string | null | undefined,
): readonly string[] {
  const clean = sanitizeFieldGuideLabel(loc ?? '', 96);
  if (!clean || locations.includes(clean)) return locations;
  return appendLimited(locations, clean, MAX_SPECIES_LOCATIONS);
}

function hasRecentCallDup(recent: readonly string[], key: string, tsMs: number): boolean {
  const prefix = `${key}@`;
  for (const item of recent) {
    if (!item.startsWith(prefix)) continue;
    const prevTs = Number(item.slice(prefix.length));
    if (Number.isFinite(prevTs) && Math.abs(tsMs - prevTs) < DEFAULT_CALL_DEDUP_WINDOW_MS) {
      return true;
    }
  }
  return false;
}

function getOrCreateEntry(
  state: SpeciesEvidenceState,
  profile: NaturalistSpeciesProfile,
  tsMs: number,
): SpeciesEvidenceEntry {
  const ringIdentity = state.ringIdentity as CanonicalRingIdentity;
  const id = makeSpeciesEntryId(ringIdentity.ringKey, profile.speciesKey);
  const existing = state.store.entriesById[id];
  const returnWindow = computeSpeciesReturnWindow(
    profile,
    state.currentSeasonQuarter,
    state.upcomingMigrations,
    state.seasonPeriodGameS,
  );
  if (existing) {
    return {
      ...existing,
      returnWindow: returnWindow.source !== 'unavailable' ? returnWindow : existing.returnWindow,
      distinguishingFeatures: profile.distinguishingFeatures,
    };
  }
  const stages = { heard: false, seen: false, observedFeeding: false, seasonalReturn: false };
  return {
    id,
    ringIdentity,
    speciesId: profile.speciesId,
    speciesKey: profile.speciesKey,
    name: profile.name,
    stages,
    heardCount: 0,
    seenCount: 0,
    lastCallCue: null,
    observedBehaviors: [],
    feedingEvidence: null,
    locations: [],
    firstSeason: null,
    observedSeasons: [],
    seasonalReturn: null,
    returnWindow,
    photos: [],
    notes: [],
    distinguishingFeatures: profile.distinguishingFeatures,
    gentleSuggestion: buildGentleSuggestion(profile, stages, returnWindow),
    updatedAtMs: tsMs,
  };
}

function commitEntry(
  state: SpeciesEvidenceState,
  entry: SpeciesEvidenceEntry,
  profile: NaturalistSpeciesProfile,
): SpeciesEvidenceState {
  const returnWindow = computeSpeciesReturnWindow(
    profile,
    state.currentSeasonQuarter,
    state.upcomingMigrations,
    state.seasonPeriodGameS,
  );
  const effectiveWindow = returnWindow.source !== 'unavailable' ? returnWindow : entry.returnWindow;
  const finalized: SpeciesEvidenceEntry = {
    ...entry,
    returnWindow: effectiveWindow,
    gentleSuggestion: buildGentleSuggestion(profile, entry.stages, effectiveWindow),
  };
  const nextOrder = [
    ...state.store.ringOrder.filter((rk) => rk !== finalized.ringIdentity.ringKey),
    finalized.ringIdentity.ringKey,
  ].slice(-MAX_SPECIES_EVIDENCE_RINGS);
  return {
    ...state,
    store: {
      v: 1,
      entriesById: { ...state.store.entriesById, [finalized.id]: finalized },
      ringOrder: nextOrder,
    },
  };
}

function applySeasonUpdate(
  entry: SpeciesEvidenceEntry,
  season: FaunaSeasonQuarter | null,
  migrationStrength: number | null,
  addedSummary: string | null,
  tsMs: number,
): SpeciesEvidenceEntry {
  if (!season) return entry;
  const firstSeason = entry.firstSeason ?? season;
  const observedSeasons = entry.observedSeasons.includes(season)
    ? entry.observedSeasons
    : [...entry.observedSeasons, season];

  if (season !== firstSeason && !entry.stages.seasonalReturn) {
    const addedNote =
      addedSummary ??
      `Returned in ${season} after initial ${firstSeason} observations; earlier facts kept.`;
    return {
      ...entry,
      firstSeason,
      observedSeasons,
      stages: { ...entry.stages, seasonalReturn: true },
      seasonalReturn: { firstSeason, returnSeason: season, addedNote, migrationStrength, tsMs },
      notes: appendLimited(
        entry.notes,
        `Seasonal return (${firstSeason} -> ${season}): ${addedNote}`,
        MAX_SPECIES_NOTES_LOG,
      ),
    };
  }
  return { ...entry, firstSeason, observedSeasons };
}

export interface CallObservationInput {
  readonly ringKey?: string | null;
  readonly kind: string;
  readonly direction?: string | null;
  readonly distanceM?: number | null;
  readonly caption?: string | null;
  readonly speciesId?: number | null;
  readonly speciesKey?: string | null;
  readonly speciesName?: string | null;
  readonly location?: string | null;
  readonly seasonQuarter?: FaunaSeasonQuarter | null;
  readonly nearbyActiveSpecies?: readonly {
    readonly speciesId?: number;
    readonly speciesKey?: string;
    readonly speciesName?: string;
  }[];
  readonly cooledDown?: boolean;
  readonly tsMs: number;
}

/**
 * Records an acoustic call observation (`arcward:fauna-call` or caption cue).
 * Deduplicates rapid identical calls across sliding `DEFAULT_CALL_DEDUP_WINDOW_MS`
 * and refuses to guess when 2+ nearby candidates lack species attribution.
 */
export function recordSpeciesCallObservation(
  state: SpeciesEvidenceState,
  input: CallObservationInput,
): SpeciesEvidenceState {
  if (!state.ringIdentity || input.cooledDown === true) return state;
  if (input.ringKey && input.ringKey !== state.ringIdentity.ringKey) return state;
  const kind = sanitizeFieldGuideLabel(input.kind, 32) || 'call';
  const direction = sanitizeFieldGuideLabel(input.direction ?? '', 32) || 'nearby';
  const explicitKey = sanitizeFieldGuideLabel(input.speciesKey ?? input.speciesName ?? '', 64);
  const dedupBase = `${state.ringIdentity.ringKey}|${kind}|${direction}|${explicitKey}`;
  if (hasRecentCallDup(state.recentCallDedupKeys, dedupBase, input.tsMs)) return state;
  const recentCallDedupKeys = appendLimited(
    state.recentCallDedupKeys,
    `${dedupBase}@${input.tsMs}`,
    24,
  );

  const distM = finiteOrNull(input.distanceM);
  const season = input.seasonQuarter ?? state.currentSeasonQuarter;
  let matched = resolveSpeciesProfileRef(state.profiles, input);
  if (
    !matched &&
    Array.isArray(input.nearbyActiveSpecies) &&
    input.nearbyActiveSpecies.length === 1
  ) {
    matched = resolveSpeciesProfileRef(state.profiles, input.nearbyActiveSpecies[0] ?? {});
  }

  if (!matched) {
    const names = (input.nearbyActiveSpecies ?? [])
      .map(
        (c) =>
          resolveSpeciesProfileRef(state.profiles, c)?.name ??
          sanitizeFieldGuideLabel(c.speciesName ?? '', 40),
      )
      .filter(Boolean);
    const caption =
      sanitizeFieldGuideLabel(input.caption ?? '', 140) ||
      `Heard ${kind} call ${direction}${distM !== null ? ` (~${Math.round(distM)} m)` : ''}${names.length > 1 ? `; ${names.length} nearby species active — observe visually before attributing` : ' — opening acoustic lead'}.`;
    return {
      ...state,
      recentCallDedupKeys,
      unresolvedCallLead: {
        caption,
        kind,
        direction,
        candidateNames: names.slice(0, 4),
        tsMs: input.tsMs,
      },
    };
  }

  let entry = getOrCreateEntry(state, matched, input.tsMs);
  const cueCaption =
    sanitizeFieldGuideLabel(input.caption ?? '', 140) ||
    `${matched.name}: ${matched.callSignature} heard ${direction}${distM !== null ? ` (${Math.round(distM)} m)` : ''}.`;
  const wasFirstHeard = !entry.stages.heard;
  entry = {
    ...entry,
    stages: { ...entry.stages, heard: true },
    heardCount: entry.heardCount + 1,
    lastCallCue: { kind, direction, distanceM: distM, caption: cueCaption, tsMs: input.tsMs },
    locations: appendLocation(entry.locations, input.location),
    notes: wasFirstHeard
      ? appendLimited(entry.notes, `Heard nearby: ${cueCaption}`, MAX_SPECIES_NOTES_LOG)
      : entry.notes,
    updatedAtMs: input.tsMs,
  };
  entry = applySeasonUpdate(
    entry,
    season,
    null,
    `Vocalisations heard again during ${season ?? 'return visit'}.`,
    input.tsMs,
  );
  return { ...commitEntry(state, entry, matched), recentCallDedupKeys, unresolvedCallLead: null };
}

export interface BehaviorSightingInput {
  readonly ringKey?: string | null;
  readonly speciesId?: number | null;
  readonly speciesKey?: string | null;
  readonly speciesName?: string | null;
  readonly discovered?: boolean;
  readonly visibleInFrame?: boolean;
  readonly occluded?: boolean;
  readonly offCamera?: boolean;
  readonly creatureCount?: number;
  readonly behavior?: FaunaBehaviorState | null;
  readonly location?: string | null;
  readonly seasonQuarter?: FaunaSeasonQuarter | null;
  readonly nearWater?: boolean;
  readonly migrationStrength?: number | null;
  readonly tsMs: number;
}

/**
 * Records a live species sighting and/or observed `@arcward/sim` behaviour state.
 * Strictly requires `behavior === 'graze'` for `observedFeeding` (never inferred from `nearWater`).
 */
export function recordSpeciesBehaviorObservation(
  state: SpeciesEvidenceState,
  input: BehaviorSightingInput,
): SpeciesEvidenceState {
  if (!state.ringIdentity) return state;
  if (input.ringKey && input.ringKey !== state.ringIdentity.ringKey) return state;
  const matched = resolveSpeciesProfileRef(state.profiles, input);
  if (!matched) return state;

  const isVisualConfirmed =
    (input.discovered === true || input.visibleInFrame === true) &&
    input.occluded !== true &&
    input.offCamera !== true &&
    (input.creatureCount === undefined || input.creatureCount > 0);
  const validBehavior =
    input.behavior && VALID_FAUNA_BEHAVIORS.has(input.behavior) ? input.behavior : null;
  if (!isVisualConfirmed && !validBehavior) return state;

  let entry = getOrCreateEntry(state, matched, input.tsMs);
  let notes = entry.notes;
  let stages = entry.stages;
  let seenCount = entry.seenCount;
  let feedingEvidence = entry.feedingEvidence;
  let observedBehaviors = entry.observedBehaviors;

  if (isVisualConfirmed) {
    if (!stages.seen) {
      notes = appendLimited(
        notes,
        `Seen${input.location ? ` at ${sanitizeFieldGuideLabel(input.location, 64)}` : ''}: ${matched.distinguishingFeatures}.`,
        MAX_SPECIES_NOTES_LOG,
      );
    }
    stages = { ...stages, seen: true };
    seenCount += 1;
  }

  if (validBehavior && isVisualConfirmed) {
    if (!observedBehaviors.includes(validBehavior)) {
      observedBehaviors = [...observedBehaviors, validBehavior];
    }
    if (validBehavior === 'graze' && !stages.observedFeeding) {
      const loc = sanitizeFieldGuideLabel(input.location ?? '', 96) || matched.habitatHint;
      const season = input.seasonQuarter ?? state.currentSeasonQuarter;
      stages = { ...stages, observedFeeding: true };
      feedingEvidence = { confirmedBy: 'sim-graze-state', location: loc, season, tsMs: input.tsMs };
      notes = appendLimited(
        notes,
        `Observed feeding (sim graze state) at ${loc}.`,
        MAX_SPECIES_NOTES_LOG,
      );
    }
  }

  entry = {
    ...entry,
    stages,
    seenCount,
    observedBehaviors,
    feedingEvidence,
    locations: isVisualConfirmed
      ? appendLocation(entry.locations, input.location)
      : entry.locations,
    notes,
    updatedAtMs: input.tsMs,
  };
  if (isVisualConfirmed) {
    const season = input.seasonQuarter ?? state.currentSeasonQuarter;
    entry = applySeasonUpdate(
      entry,
      season,
      finiteOrNull(input.migrationStrength),
      validBehavior === 'graze'
        ? `Returned in ${season ?? 'new season'} and observed grazing.`
        : validBehavior
          ? `Returned in ${season ?? 'new season'} (${validBehavior}).`
          : null,
      input.tsMs,
    );
  }
  return commitEntry(state, entry, matched);
}

export interface PhotoObservationInput {
  readonly photoId: string;
  readonly camera: PhotoFramingCameraInput;
  readonly candidates: readonly PhotoFramingSubjectInput[];
  readonly sector: string;
  readonly timeS: number;
  readonly seasonQuarter?: FaunaSeasonQuarter | null;
  readonly thumbnailUrl?: string | null;
  readonly tsMs: number;
}

export interface PhotoObservationResult {
  readonly state: SpeciesEvidenceState;
  readonly recorded: boolean;
  readonly attributedSpeciesKey: string | null;
  readonly reason: PhotoVisibilityReason | 'unrelated' | 'ambiguous';
}

/** Records a photo strictly when a single candidate is framed, unoccluded, and on the same ring. */
export function recordSpeciesPhotoObservation(
  state: SpeciesEvidenceState,
  input: PhotoObservationInput,
): PhotoObservationResult {
  if (!state.ringIdentity || input.camera.ringKey !== state.ringIdentity.ringKey) {
    return { state, recorded: false, attributedSpeciesKey: null, reason: 'wrong-ring' };
  }
  const match = selectFramedPhotoSubject(input.camera, input.candidates, state.profiles);
  if (!match.ok) {
    return { state, recorded: false, attributedSpeciesKey: null, reason: match.reason };
  }

  const sector = sanitizeFieldGuideLabel(input.sector, 64) || 'unknown-sector';
  const season = input.seasonQuarter ?? state.currentSeasonQuarter;
  const beh =
    match.candidate.behavior && VALID_FAUNA_BEHAVIORS.has(match.candidate.behavior)
      ? match.candidate.behavior
      : null;

  let nextState = recordSpeciesBehaviorObservation(state, {
    ringKey: input.camera.ringKey,
    speciesKey: match.profile.speciesKey,
    speciesId: match.profile.speciesId,
    discovered: true,
    visibleInFrame: true,
    creatureCount: 1,
    behavior: beh,
    location: sector,
    seasonQuarter: season,
    tsMs: input.tsMs,
  });

  const entryId = makeSpeciesEntryId(state.ringIdentity.ringKey, match.profile.speciesKey);
  const curEntry = nextState.store.entriesById[entryId];
  if (!curEntry) {
    return { state: nextState, recorded: false, attributedSpeciesKey: null, reason: 'unrelated' };
  }
  const cleanPhotoId = sanitizeFieldGuideLabel(input.photoId, 96) || `photo-${input.tsMs}`;
  if (curEntry.photos.some((p) => p.id === cleanPhotoId)) {
    return {
      state: nextState,
      recorded: true,
      attributedSpeciesKey: match.profile.speciesKey,
      reason: 'framed',
    };
  }
  const photoRecord: SpeciesPhotoEvidence = {
    id: cleanPhotoId,
    sector,
    distanceM: Math.round(match.vis.distanceM),
    offsetDeg: Math.round(match.vis.offsetDeg * 10) / 10,
    behaviorAtCapture: beh,
    seasonQuarter: season,
    timeS: input.timeS,
    thumbnailUrl: sanitizeThumbnailUrl(input.thumbnailUrl),
    caption: `${match.profile.name} framed at ${Math.round(match.vis.distanceM)} m in ${sector}${beh ? ` (${beh})` : ''}.`,
    tsMs: input.tsMs,
  };
  nextState = commitEntry(
    nextState,
    {
      ...curEntry,
      photos: appendLimited(curEntry.photos, photoRecord, MAX_SPECIES_EVIDENCE_PHOTOS),
      notes: appendLimited(curEntry.notes, photoRecord.caption, MAX_SPECIES_NOTES_LOG),
      updatedAtMs: input.tsMs,
    },
    match.profile,
  );
  return {
    state: nextState,
    recorded: true,
    attributedSpeciesKey: match.profile.speciesKey,
    reason: 'framed',
  };
}

/** Batch-processes `arcward:fauna-guide` species summaries in O(N) over existing event state. */
export function recordFaunaGuideSnapshot(
  state: SpeciesEvidenceState,
  speciesList: readonly {
    readonly id: number;
    readonly discovered: boolean;
    readonly creatureCount: number;
    readonly behavior: FaunaBehaviorState;
  }[],
  opts: {
    readonly ringKey?: string | null;
    readonly location?: string | null;
    readonly seasonQuarter?: FaunaSeasonQuarter | null;
    readonly tsMs: number;
  },
): SpeciesEvidenceState {
  if (!state.ringIdentity) return state;
  if (opts.ringKey && opts.ringKey !== state.ringIdentity.ringKey) return state;
  let next = state;
  for (const sp of speciesList) {
    if (!sp.discovered || sp.creatureCount <= 0) continue;
    next = recordSpeciesBehaviorObservation(next, {
      ringKey: state.ringIdentity.ringKey,
      speciesId: sp.id,
      discovered: true,
      creatureCount: sp.creatureCount,
      behavior: sp.behavior,
      location: opts.location,
      seasonQuarter: opts.seasonQuarter,
      tsMs: opts.tsMs,
    });
  }
  return next;
}

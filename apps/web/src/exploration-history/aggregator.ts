// Read-only federated aggregator joining multi-ring history by canonical identity (#5983).
import {
  type HistoryIngestBucket,
  ingestSecondaryHistoryCollections,
} from './ingest-collections.ts';
import {
  buildCanonicalHistoryLink,
  buildTravelTarget,
  extractGeneratorFromRingKey,
  extractSeedHintFromRingKey,
  formatRingDisplayName,
  makeRingIdentityId,
  normalizeCanonicalPath,
  resolveGeneratorStatus,
  sanitizeHistoryText,
  slugifyRingName,
} from './links.ts';
import type {
  ExplorationHistoryIndex,
  ExplorationRawSnapshot,
  HistoryContextMode,
  HistorySourceId,
  HistoryVehicleKind,
  HistoryVehicleRecord,
  UnifiedHistoryItem,
  UnifiedRingRecord,
} from './types.ts';

function vehicleLabel(kind: HistoryVehicleKind, customLabel?: string): string {
  if (customLabel) return customLabel;
  switch (kind) {
    case 'flycycle':
      return 'Flycycle';
    case 'ship':
      return 'Orbital Ship';
    case 'glider':
      return 'Thermal Glider';
    default:
      return 'Survey Suit';
  }
}

function maxValidTs(a: number | null, b: number | null): number | null {
  if (a !== null && b !== null) return Math.max(a, b);
  return a ?? b;
}

function compareDescKnownThenUnknown(a: number | null, b: number | null): number {
  if (a !== null && b !== null) return b - a;
  if (a !== null) return -1;
  if (b !== null) return 1;
  return 0;
}

export interface AggregateHistoryOptions {
  readonly knownGenerators?: ReadonlySet<string> | null;
  readonly builtAtMs?: number;
}

/**
 * Joins multi-ring exploration records across stores by `(ringKey, context)`.
 * Preserves unknown timestamps (`null`), preserves text authorship, never fabricates unreliable
 * vehicle positions, and keeps same-named / private-vs-shared rings distinct.
 */
export function aggregateExplorationHistory(
  raw: ExplorationRawSnapshot,
  opts: AggregateHistoryOptions = {},
): ExplorationHistoryIndex {
  const buckets = new Map<string, HistoryIngestBucket>();
  const ringKeyToSlugs = new Map<string, string>();
  const slugToRingKeys = new Map<string, string[]>();

  const rememberSlugMapping = (ringKey: string, slug: string): void => {
    if (!ringKey || !slug) return;
    if (!ringKeyToSlugs.has(ringKey)) ringKeyToSlugs.set(ringKey, slug);
    const list = slugToRingKeys.get(slug) ?? [];
    if (!list.includes(ringKey)) {
      list.push(ringKey);
      slugToRingKeys.set(slug, list);
    }
  };

  const getOrCreateBucket = (input: {
    readonly ringKey: string;
    readonly context?: HistoryContextMode;
    readonly ringSlug?: string;
    readonly ringName?: string;
    readonly generatorId?: string;
    readonly source: HistorySourceId;
  }): HistoryIngestBucket => {
    const context: HistoryContextMode = input.context ?? 'private';
    const ringKey = sanitizeHistoryText(input.ringKey, 160) || 'ring-v1:local:0';
    const identity = makeRingIdentityId(ringKey, context);
    let bucket = buckets.get(identity);
    const inferredSlug = input.ringSlug
      ? slugifyRingName(input.ringSlug)
      : input.ringName
        ? slugifyRingName(input.ringName)
        : (ringKeyToSlugs.get(ringKey) ?? slugifyRingName(ringKey.split(':')[0] ?? 'ring'));
    const displayName =
      sanitizeHistoryText(input.ringName, 80) || formatRingDisplayName(inferredSlug);
    const genId =
      sanitizeHistoryText(input.generatorId, 80) || extractGeneratorFromRingKey(ringKey);

    if (!bucket) {
      bucket = {
        ringIdentityId: identity,
        ringKey,
        ringSlug: inferredSlug,
        displayName,
        context,
        generatorId: genId,
        lastVisitedAtMs: null,
        lastVisitSummary: 'Recorded exploration history',
        vehicle: null,
        itemsByDedup: new Map(),
        sources: new Set([input.source]),
      };
      buckets.set(identity, bucket);
    } else {
      bucket.sources.add(input.source);
      if (input.ringName && bucket.displayName === formatRingDisplayName(bucket.ringSlug)) {
        bucket.displayName = sanitizeHistoryText(input.ringName, 80);
      }
      if (input.ringSlug && bucket.ringSlug === 'ring-v1') {
        bucket.ringSlug = slugifyRingName(input.ringSlug);
      }
      if (input.generatorId && bucket.generatorId === 'ring-v1') {
        bucket.generatorId = sanitizeHistoryText(input.generatorId, 80);
      }
    }
    rememberSlugMapping(ringKey, bucket.ringSlug);
    return bucket;
  };

  const addItem = (bucket: HistoryIngestBucket, item: UnifiedHistoryItem): void => {
    const existing = bucket.itemsByDedup.get(item.dedupKey);
    if (!existing) {
      bucket.itemsByDedup.set(item.dedupKey, item);
      return;
    }
    // Prefer richer author / pinned / valid timestamp / available photo without duplicating.
    const mergedTs = maxValidTs(existing.recordedAtMs, item.recordedAtMs);
    const preferNew =
      (item.pinned && !existing.pinned) ||
      (item.recordedAtMs !== null && existing.recordedAtMs === null) ||
      (item.summary.length > existing.summary.length && item.source === 'field-journal');
    const chosen = preferNew ? item : existing;
    bucket.itemsByDedup.set(item.dedupKey, {
      ...chosen,
      pinned: existing.pinned || item.pinned,
      recordedAtMs: mergedTs,
    });
  };

  // Seed slug->ringKey hints from expeditionJournal + fieldJournals + ringAtlas + fastTravel first.
  for (const r of raw.expeditionJournal?.rings ?? []) {
    rememberSlugMapping(r.ringKey, r.ringSlug ?? slugifyRingName(r.worldName));
  }
  for (const r of raw.fieldJournals ?? []) {
    if (r.ringSlug || r.ringName) {
      rememberSlugMapping(r.ringKey, slugifyRingName(r.ringSlug ?? r.ringName ?? ''));
    }
  }
  for (const b of raw.ringAtlasBookmarks ?? []) {
    if (b.ringName) rememberSlugMapping(b.ringKey, slugifyRingName(b.ringName));
  }

  // 1. Live session (authoritative for `vehicle.status === 'current'`).
  if (raw.currentSession) {
    const cs = raw.currentSession;
    const bucket = getOrCreateBucket({
      ringKey: cs.ringKey,
      context: cs.context,
      ringSlug: cs.ringSlug,
      ringName: cs.ringName,
      generatorId: cs.generatorId,
      source: 'live-session',
    });
    bucket.lastVisitSummary = 'Active ring right now';
    if (cs.vehicle) {
      bucket.vehicle = {
        kind: cs.vehicle.kind,
        label: vehicleLabel(cs.vehicle.kind, cs.vehicle.label),
        status: 'current',
        reliability: 'reliable',
        source: 'live-session',
        ringIdentityId: bucket.ringIdentityId,
        sectorCode: cs.vehicle.sectorCode ?? null,
        pos: cs.vehicle.pos ?? null,
        observedAtMs: cs.vehicle.observedAtMs ?? null,
        canonicalUrl:
          cs.canonicalUrl ??
          buildCanonicalHistoryLink({
            ringSlug: bucket.ringSlug,
            context: bucket.context,
            generatorId: bucket.generatorId,
          }),
      };
    }
  }

  // 2. Atlas store (`arcward-atlas`)
  for (const atlas of raw.atlasRings ?? []) {
    const bucket = getOrCreateBucket({
      ringKey: atlas.ringKey,
      context: atlas.context,
      ringSlug: atlas.ringSlug,
      ringName: atlas.ringName,
      generatorId: atlas.generatorId,
      source: 'atlas-store',
    });
    bucket.lastVisitedAtMs = maxValidTs(bucket.lastVisitedAtMs, atlas.savedAtMs);
    if (atlas.entries > 0) {
      bucket.lastVisitSummary = `${atlas.entries} surveyed atlas cells`;
    }
  }

  // 3. Expedition Journal (`arcward.journal.v1`)
  for (const ringRec of raw.expeditionJournal?.rings ?? []) {
    const bucket = getOrCreateBucket({
      ringKey: ringRec.ringKey,
      context: ringRec.context,
      ringSlug: ringRec.ringSlug ?? slugifyRingName(ringRec.worldName),
      ringName: ringRec.worldName,
      generatorId: ringRec.generatorId,
      source: 'expedition-journal',
    });
    const milestoneTimes = Object.values(ringRec.milestones).filter(
      (n): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0,
    );
    const maxMilestone = milestoneTimes.length > 0 ? Math.max(...milestoneTimes) : null;
    bucket.lastVisitedAtMs = maxValidTs(bucket.lastVisitedAtMs, maxMilestone);
    if (ringRec.walkDistanceM > 0 || ringRec.flightDistanceM > 0) {
      bucket.lastVisitSummary = `Explored ${(ringRec.walkDistanceM / 1000).toFixed(1)} km on foot · ${(ringRec.flightDistanceM / 1000).toFixed(1)} km airborne`;
    }
  }

  for (const entry of raw.expeditionJournal?.entries ?? []) {
    const bucket = getOrCreateBucket({
      ringKey: entry.ringKey,
      context: entry.context,
      ringSlug: slugifyRingName(entry.worldName),
      ringName: entry.worldName,
      generatorId: entry.generator,
      source: 'expedition-journal',
    });
    bucket.lastVisitedAtMs = maxValidTs(bucket.lastVisitedAtMs, entry.createdAtMs);
    const gen = resolveGeneratorStatus(bucket.generatorId, opts.knownGenerators);
    const url = buildCanonicalHistoryLink({
      ringSlug: bucket.ringSlug,
      context: bucket.context,
      generatorId: bucket.generatorId,
      rawUrl: entry.deepLinkUrl,
    });
    const pos: HistoryVehicleRecord['pos'] = {
      ts0: 0,
      s: entry.posS,
      u: entry.posU,
      h: entry.altitudeM,
    };
    const norm = normalizeCanonicalPath(url);
    const title = entry.note || `${entry.habitatClass} log`;
    addItem(bucket, {
      id: `ej:${entry.id}`,
      dedupKey: `note:${entry.id}`,
      category: 'sites',
      kind: 'note',
      title,
      summary: `${entry.mode} · ${entry.stripLabel ?? entry.habitatClass}`,
      source: 'expedition-journal',
      author: entry.author || 'local',
      recordedAtMs: entry.createdAtMs,
      sectorCode: norm.sectorCode,
      pos,
      pinned: entry.pinned,
      canonicalUrl: url,
      travelTarget: buildTravelTarget({
        label: title,
        ringIdentityId: bucket.ringIdentityId,
        ringKey: bucket.ringKey,
        ringSlug: bucket.ringSlug,
        ringName: bucket.displayName,
        context: bucket.context,
        generatorId: bucket.generatorId,
        generatorLabel: gen.label,
        generatorAvailable: gen.available,
        canonicalUrl: url,
        pos,
        sectorCode: norm.sectorCode,
      }),
    });
  }

  // 4. Field Journal (`arcward-field-journal-v1`)
  for (const fj of raw.fieldJournals ?? []) {
    const bucket = getOrCreateBucket({
      ringKey: fj.ringKey,
      context: fj.context,
      ringSlug: fj.ringSlug,
      ringName: fj.ringName,
      generatorId: fj.generatorId,
      source: 'field-journal',
    });
    const gen = resolveGeneratorStatus(bucket.generatorId, opts.knownGenerators);
    for (const entry of fj.entries) {
      bucket.lastVisitedAtMs = maxValidTs(bucket.lastVisitedAtMs, entry.recordedAtMs ?? null);
      const isPhoto = entry.kind === 'postcard';
      const category = isPhoto ? 'photos' : 'sites';
      const kind = isPhoto ? 'photo' : 'discovery';
      const title = entry.note
        ? entry.note
        : entry.glyph
          ? `${entry.kind} (${entry.glyph} glyph)`
          : `${entry.kind} in ${entry.sectorCode || 'ring floor'}`;
      const url = buildCanonicalHistoryLink({
        ringSlug: bucket.ringSlug,
        context: bucket.context,
        generatorId: bucket.generatorId,
      });
      // Stable deduplication key allows repeated discoveries of same site/glyph/sector to fold cleanly.
      const dedupKey = entry.glyph
        ? `fj:${entry.kind}:${entry.glyph}:${entry.sectorCode}`
        : `fj:${entry.id}`;

      addItem(bucket, {
        id: `fj:${entry.id}`,
        dedupKey,
        category,
        kind,
        title,
        summary: `${entry.tags.join(', ') || entry.kind}${entry.elevationM ? ` · ${Math.round(entry.elevationM)} m` : ''}`,
        source: 'field-journal',
        author: entry.author || 'local',
        recordedAtMs: entry.recordedAtMs ?? null,
        sectorCode: entry.sectorCode || null,
        pos: entry.pos,
        pinned: entry.pinned,
        canonicalUrl: url,
        travelTarget: buildTravelTarget({
          label: title,
          ringIdentityId: bucket.ringIdentityId,
          ringKey: bucket.ringKey,
          ringSlug: bucket.ringSlug,
          ringName: bucket.displayName,
          context: bucket.context,
          generatorId: bucket.generatorId,
          generatorLabel: gen.label,
          generatorAvailable: gen.available,
          canonicalUrl: url,
          pos: entry.pos,
          sectorCode: entry.sectorCode || null,
        }),
        ...(isPhoto
          ? {
              photo: {
                key: `fj-photo:${entry.id}`,
                imageStatus: 'unloaded' as const,
              },
            }
          : {}),
      });

      if (entry.vehicleKind && !bucket.vehicle) {
        bucket.vehicle = {
          kind: entry.vehicleKind,
          label: vehicleLabel(entry.vehicleKind),
          status: 'last-seen',
          reliability: 'reliable',
          source: 'field-journal',
          ringIdentityId: bucket.ringIdentityId,
          sectorCode: entry.sectorCode || null,
          pos: entry.pos,
          observedAtMs: entry.recordedAtMs ?? null,
          canonicalUrl: url,
        };
      }
    }
  }

  // 5. Fast travel (`arcward.fasttravel.v1`)
  for (const ft of raw.fastTravel?.rings ?? []) {
    const bucket = getOrCreateBucket({
      ringKey: ft.ringKey,
      context: ft.context,
      ringSlug: ft.ringSlug,
      ringName: ft.ringName,
      generatorId: ft.generatorId,
      source: 'fast-travel',
    });
    const gen = resolveGeneratorStatus(bucket.generatorId, opts.knownGenerators);
    for (const h of ft.history) {
      bucket.lastVisitedAtMs = maxValidTs(bucket.lastVisitedAtMs, h.visitedAtMs);
      const url = buildCanonicalHistoryLink({
        ringSlug: bucket.ringSlug,
        context: bucket.context,
        generatorId: bucket.generatorId,
      });
      addItem(bucket, {
        id: `ft-h:${h.id}`,
        dedupKey: `site:${h.id}`,
        category: 'sites',
        kind: 'site',
        title: h.label,
        summary: `Fast-travel visit (${h.mode})`,
        source: 'fast-travel',
        author: 'local',
        recordedAtMs: h.visitedAtMs,
        sectorCode: null,
        pos: h.pos,
        pinned: false,
        canonicalUrl: url,
        travelTarget: buildTravelTarget({
          label: h.label,
          ringIdentityId: bucket.ringIdentityId,
          ringKey: bucket.ringKey,
          ringSlug: bucket.ringSlug,
          ringName: bucket.displayName,
          context: bucket.context,
          generatorId: bucket.generatorId,
          generatorLabel: gen.label,
          generatorAvailable: gen.available,
          canonicalUrl: url,
          pos: h.pos,
          sectorCode: null,
        }),
      });
    }
    for (const b of ft.bookmarks) {
      bucket.lastVisitedAtMs = maxValidTs(bucket.lastVisitedAtMs, b.createdAtMs);
      const url = buildCanonicalHistoryLink({
        ringSlug: bucket.ringSlug,
        context: bucket.context,
        generatorId: bucket.generatorId,
      });
      addItem(bucket, {
        id: `ft-bm:${b.id}`,
        dedupKey: `site:${b.id}`,
        category: 'sites',
        kind: 'site',
        title: b.label,
        summary: 'Fast-travel saved bookmark',
        source: 'fast-travel',
        author: 'local',
        recordedAtMs: b.createdAtMs,
        sectorCode: null,
        pos: b.pos,
        pinned: true,
        canonicalUrl: url,
        travelTarget: buildTravelTarget({
          label: b.label,
          ringIdentityId: bucket.ringIdentityId,
          ringKey: bucket.ringKey,
          ringSlug: bucket.ringSlug,
          ringName: bucket.displayName,
          context: bucket.context,
          generatorId: bucket.generatorId,
          generatorLabel: gen.label,
          generatorAvailable: gen.available,
          canonicalUrl: url,
          pos: b.pos,
          sectorCode: null,
        }),
      });
    }
  }

  ingestSecondaryHistoryCollections(raw, {
    slugToRingKeys,
    knownGenerators: opts.knownGenerators,
    getOrCreateBucket,
    addItem,
    maxValidTs,
    vehicleLabel,
  });

  // Detect duplicate display names so we highlight seed/generator/context disambiguators clearly.
  const nameCounts = new Map<string, number>();
  for (const bucket of buckets.values()) {
    const key = bucket.displayName.toLowerCase();
    nameCounts.set(key, (nameCounts.get(key) ?? 0) + 1);
  }

  const rings: UnifiedRingRecord[] = [];
  for (const bucket of buckets.values()) {
    const gen = resolveGeneratorStatus(bucket.generatorId, opts.knownGenerators);
    const items = [...bucket.itemsByDedup.values()].sort((a, b) => {
      const tsCmp = compareDescKnownThenUnknown(a.recordedAtMs, b.recordedAtMs);
      if (tsCmp !== 0) return tsCmp;
      return a.title < b.title ? -1 : a.title > b.title ? 1 : a.id < b.id ? -1 : 1;
    });

    const dupName = (nameCounts.get(bucket.displayName.toLowerCase()) ?? 0) > 1;
    const seedHint = extractSeedHintFromRingKey(bucket.ringKey);
    const modeTag = bucket.context === 'shared' ? 'Shared (/w/)' : 'Private (/r/)';
    const disambiguator = dupName
      ? `${modeTag} · ${gen.label} · seed ${seedHint}`
      : `${modeTag} · ${gen.label}`;

    let sites = 0;
    let species = 0;
    let photos = 0;
    let openLeads = 0;
    for (const item of items) {
      if (item.category === 'sites') sites++;
      else if (item.category === 'species') species++;
      else if (item.category === 'photos') photos++;
      else if (item.category === 'open-leads') openLeads++;
    }

    const returnUrl = buildCanonicalHistoryLink({
      ringSlug: bucket.ringSlug,
      context: bucket.context,
      generatorId: bucket.generatorId,
    });

    const returnAnchor = items[0];
    const returnTarget = buildTravelTarget({
      label: returnAnchor ? `Return near ${returnAnchor.title}` : `Return to ${bucket.displayName}`,
      ringIdentityId: bucket.ringIdentityId,
      ringKey: bucket.ringKey,
      ringSlug: bucket.ringSlug,
      ringName: bucket.displayName,
      context: bucket.context,
      generatorId: bucket.generatorId,
      generatorLabel: gen.label,
      generatorAvailable: gen.available,
      canonicalUrl: returnAnchor?.canonicalUrl ?? returnUrl,
      pos: bucket.vehicle?.pos ?? returnAnchor?.pos ?? null,
      sectorCode: bucket.vehicle?.sectorCode ?? returnAnchor?.sectorCode ?? null,
    });

    rings.push({
      ringIdentityId: bucket.ringIdentityId,
      ringKey: bucket.ringKey,
      ringSlug: bucket.ringSlug,
      displayName: bucket.displayName,
      disambiguator,
      context: bucket.context,
      generatorId: gen.id,
      generatorLabel: gen.label,
      generatorAvailable: gen.available,
      generatorFallbackNote: gen.fallbackNote,
      lastVisitedAtMs: bucket.lastVisitedAtMs,
      lastVisitSummary: bucket.lastVisitSummary,
      vehicle: bucket.vehicle,
      returnTarget,
      counts: {
        sites,
        species,
        photos,
        openLeads,
        total: items.length,
      },
      items,
      sources: [...bucket.sources].sort(),
    });
  }

  rings.sort((a, b) => {
    const aCur = a.vehicle?.status === 'current' ? 1 : 0;
    const bCur = b.vehicle?.status === 'current' ? 1 : 0;
    if (aCur !== bCur) return bCur - aCur;
    const tsCmp = compareDescKnownThenUnknown(a.lastVisitedAtMs, b.lastVisitedAtMs);
    if (tsCmp !== 0) return tsCmp;
    return a.displayName < b.displayName
      ? -1
      : a.displayName > b.displayName
        ? 1
        : a.ringIdentityId < b.ringIdentityId
          ? -1
          : 1;
  });

  return {
    rings,
    sectionErrors: raw.sectionErrors ? [...raw.sectionErrors] : [],
    builtAtMs: opts.builtAtMs ?? 0,
  };
}

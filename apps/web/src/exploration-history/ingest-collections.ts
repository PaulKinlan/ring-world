// Secondary collection ingesters for Exploration History (#5983): ring-atlas, waypoints,
// fauna, ring-codex, lore-decoder, vista-bookmarks, day-postcards, gear, and system-space.
import type { RingPos } from '@arcward/core';
import {
  buildCanonicalHistoryLink,
  buildTravelTarget,
  formatRingDisplayName,
  normalizeCanonicalPath,
  resolveGeneratorStatus,
  slugifyRingName,
} from './links.ts';
import type {
  ExplorationRawSnapshot,
  HistoryContextMode,
  HistorySourceId,
  HistoryVehicleKind,
  HistoryVehicleRecord,
  UnifiedHistoryItem,
} from './types.ts';

export interface HistoryIngestBucket {
  readonly ringIdentityId: string;
  readonly ringKey: string;
  ringSlug: string;
  displayName: string;
  readonly context: HistoryContextMode;
  generatorId: string;
  lastVisitedAtMs: number | null;
  lastVisitSummary: string;
  vehicle: HistoryVehicleRecord | null;
  readonly itemsByDedup: Map<string, UnifiedHistoryItem>;
  readonly sources: Set<HistorySourceId>;
}

export interface HistoryIngestContext {
  readonly slugToRingKeys: Map<string, string[]>;
  readonly knownGenerators: ReadonlySet<string> | null | undefined;
  readonly getOrCreateBucket: (input: {
    readonly ringKey: string;
    readonly context?: HistoryContextMode;
    readonly ringSlug?: string;
    readonly ringName?: string;
    readonly generatorId?: string;
    readonly source: HistorySourceId;
  }) => HistoryIngestBucket;
  readonly addItem: (bucket: HistoryIngestBucket, item: UnifiedHistoryItem) => void;
  readonly maxValidTs: (a: number | null, b: number | null) => number | null;
  readonly vehicleLabel: (kind: HistoryVehicleKind, customLabel?: string) => string;
}

export function ingestSecondaryHistoryCollections(
  raw: ExplorationRawSnapshot,
  ctx: HistoryIngestContext,
): void {
  const { getOrCreateBucket, addItem, maxValidTs, knownGenerators, slugToRingKeys, vehicleLabel } =
    ctx;

  // 6. Ring Atlas bookmarks (`arcward.atlas.v1`) — preserves `/r/` private vs `/w/` shared context.
  for (const bm of raw.ringAtlasBookmarks ?? []) {
    const context: HistoryContextMode = bm.pathKind === '/w' ? 'shared' : 'private';
    const bucket = getOrCreateBucket({
      ringKey: bm.ringKey,
      context,
      ringName: bm.ringName,
      generatorId: bm.generatorId,
      source: 'ring-atlas',
    });
    bucket.lastVisitedAtMs = maxValidTs(bucket.lastVisitedAtMs, bm.createdAt);
    const gen = resolveGeneratorStatus(bucket.generatorId, knownGenerators);
    const pos: RingPos = { ts0: 0, s: bm.s, u: bm.u, h: bm.h };
    const url = buildCanonicalHistoryLink({
      ringSlug: bucket.ringSlug,
      context,
      generatorId: bucket.generatorId,
    });
    addItem(bucket, {
      id: `ra:${bm.id}`,
      dedupKey: `ra:${bm.id}`,
      category: 'sites',
      kind: 'site',
      title: bm.label,
      summary: `${context === 'shared' ? 'Shared (/w/)' : 'Private (/r/)'} ring atlas bookmark`,
      source: 'ring-atlas',
      author: 'local',
      recordedAtMs: bm.createdAt,
      sectorCode: null,
      pos,
      pinned: true,
      canonicalUrl: url,
      travelTarget: buildTravelTarget({
        label: bm.label,
        ringIdentityId: bucket.ringIdentityId,
        ringKey: bucket.ringKey,
        ringSlug: bucket.ringSlug,
        ringName: bucket.displayName,
        context,
        generatorId: bucket.generatorId,
        generatorLabel: gen.label,
        generatorAvailable: gen.available,
        canonicalUrl: url,
        pos,
        sectorCode: null,
      }),
    });
  }

  // 7. Custom waypoints (`arcward.waypoints.v1:<ringName>:<ringClass>`)
  for (const group of raw.customWaypoints ?? []) {
    const matchedKey =
      group.ringKey ??
      slugToRingKeys.get(slugifyRingName(group.ringName))?.[0] ??
      `ring-v1:${slugifyRingName(group.ringName)}:0`;
    const bucket = getOrCreateBucket({
      ringKey: matchedKey,
      context: group.context,
      ringSlug: slugifyRingName(group.ringName),
      ringName: group.ringName,
      source: 'waypoints',
    });
    const gen = resolveGeneratorStatus(bucket.generatorId, knownGenerators);
    for (const pin of group.pins) {
      bucket.lastVisitedAtMs = maxValidTs(bucket.lastVisitedAtMs, pin.createdAtMs);
      const url = buildCanonicalHistoryLink({
        ringSlug: bucket.ringSlug,
        context: bucket.context,
        generatorId: bucket.generatorId,
      });
      addItem(bucket, {
        id: `wp:${pin.id}`,
        dedupKey: `wp:${pin.id}`,
        category: 'sites',
        kind: 'site',
        title: pin.name,
        summary: pin.summary,
        source: 'waypoints',
        author: 'local',
        recordedAtMs: pin.createdAtMs,
        sectorCode: null,
        pos: pin.pos,
        pinned: true,
        canonicalUrl: url,
        travelTarget: buildTravelTarget({
          label: pin.name,
          ringIdentityId: bucket.ringIdentityId,
          ringKey: bucket.ringKey,
          ringSlug: bucket.ringSlug,
          ringName: bucket.displayName,
          context: bucket.context,
          generatorId: bucket.generatorId,
          generatorLabel: gen.label,
          generatorAvailable: gen.available,
          canonicalUrl: url,
          pos: pin.pos,
          sectorCode: null,
        }),
      });
    }
  }

  // 8. Fauna sightings (`arcward.fauna.sightings.v1`)
  for (const fauna of raw.faunaSightings ?? []) {
    const bucket = getOrCreateBucket({
      ringKey: fauna.ringKey,
      context: fauna.context,
      ringSlug: fauna.ringSlug,
      ringName: fauna.ringName,
      generatorId: fauna.generatorId,
      source: 'fauna',
    });
    bucket.lastVisitedAtMs = maxValidTs(bucket.lastVisitedAtMs, fauna.observedAtMs ?? null);
    const gen = resolveGeneratorStatus(bucket.generatorId, knownGenerators);
    const url = buildCanonicalHistoryLink({
      ringSlug: bucket.ringSlug,
      context: bucket.context,
      generatorId: bucket.generatorId,
    });
    for (const sid of fauna.speciesIds) {
      const spLabel =
        fauna.speciesLabels && Object.hasOwn(fauna.speciesLabels, String(sid))
          ? fauna.speciesLabels[String(sid)]
          : `Species #${sid}`;
      addItem(bucket, {
        id: `fauna:${bucket.ringKey}:${sid}`,
        dedupKey: `fauna:${sid}`,
        category: 'species',
        kind: 'species',
        title: spLabel || `Species #${sid}`,
        summary: 'Catalogued wildlife sighting',
        source: 'fauna',
        author: 'local',
        recordedAtMs: fauna.observedAtMs ?? null,
        sectorCode: null,
        pos: null,
        pinned: false,
        canonicalUrl: url,
        travelTarget: buildTravelTarget({
          label: spLabel || `Species #${sid}`,
          ringIdentityId: bucket.ringIdentityId,
          ringKey: bucket.ringKey,
          ringSlug: bucket.ringSlug,
          ringName: bucket.displayName,
          context: bucket.context,
          generatorId: bucket.generatorId,
          generatorLabel: gen.label,
          generatorAvailable: gen.available,
          canonicalUrl: url,
          pos: null,
          sectorCode: null,
        }),
      });
    }
  }

  // 9. Ring Codex landmarks (`arcward.ring-codex.discoveries.v1`)
  for (const codex of raw.ringCodex ?? []) {
    const bucket = getOrCreateBucket({
      ringKey: codex.ringKey,
      context: codex.context,
      ringSlug: codex.ringSlug,
      ringName: codex.ringName,
      generatorId: codex.generatorId,
      source: 'ring-codex',
    });
    const gen = resolveGeneratorStatus(bucket.generatorId, knownGenerators);
    const url = buildCanonicalHistoryLink({
      ringSlug: bucket.ringSlug,
      context: bucket.context,
      generatorId: bucket.generatorId,
    });
    for (const lm of codex.landmarks) {
      bucket.lastVisitedAtMs = maxValidTs(bucket.lastVisitedAtMs, lm.discoveredAtMs ?? null);
      const pos: RingPos = { ts0: 0, s: lm.worldS, u: 0, h: 0 };
      const title = lm.name || formatRingDisplayName(lm.id);
      addItem(bucket, {
        id: `codex:${lm.id}`,
        dedupKey: `codex:${lm.id}`,
        category: 'sites',
        kind: 'discovery',
        title,
        summary: 'Ring Codex landmark discovery',
        source: 'ring-codex',
        author: 'local',
        recordedAtMs: lm.discoveredAtMs ?? null,
        sectorCode: null,
        pos,
        pinned: false,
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
          sectorCode: null,
        }),
      });
    }
  }

  // 10. Lore Decoder open leads (`arcward:lore-decoder:<ringKey>`)
  for (const lore of raw.loreDecoder ?? []) {
    const bucket = getOrCreateBucket({
      ringKey: lore.ringKey,
      context: lore.context,
      ringSlug: lore.ringSlug,
      ringName: lore.ringName,
      generatorId: lore.generatorId,
      source: 'lore-decoder',
    });
    const gen = resolveGeneratorStatus(bucket.generatorId, knownGenerators);
    const decodedSet = new Set(lore.decoded);
    const url = buildCanonicalHistoryLink({
      ringSlug: bucket.ringSlug,
      context: bucket.context,
      generatorId: bucket.generatorId,
    });
    for (const [concept, count] of Object.entries(lore.sightings)) {
      if (decodedSet.has(concept) || count >= 3) continue;
      const title = `Open lead: "${concept}" glyph (${count}/3 sightings)`;
      addItem(bucket, {
        id: `lore-lead:${concept}`,
        dedupKey: `lore-lead:${concept}`,
        category: 'open-leads',
        kind: 'open-lead',
        title,
        summary: `Needs ${Math.max(1, 3 - count)} more inscription sighting(s) to decode`,
        source: 'lore-decoder',
        author: 'local',
        recordedAtMs: null,
        sectorCode: lore.studiedSites[0] ?? null,
        pos: null,
        pinned: true,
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
          pos: null,
          sectorCode: lore.studiedSites[0] ?? null,
        }),
        lead: {
          conceptId: concept,
          sightings: count,
          requiredSightings: 3,
        },
      });
    }
  }

  // 11. Vista Bookmarks (`arcward.vista-bookmarks.v1`)
  for (const vista of raw.vistaBookmarks ?? []) {
    const norm = normalizeCanonicalPath(vista.path);
    const slug = norm.ringSlug ?? slugifyRingName(vista.ring);
    const context: HistoryContextMode = norm.context ?? 'private';
    const matchedKey = vista.ringKey ?? slugToRingKeys.get(slug)?.[0] ?? `ring-v1:${slug}:0`;
    const bucket = getOrCreateBucket({
      ringKey: matchedKey,
      context,
      ringSlug: slug,
      ringName: formatRingDisplayName(vista.ring || slug),
      generatorId: vista.generatorId ?? norm.generatorId ?? undefined,
      source: 'vista-bookmarks',
    });
    bucket.lastVisitedAtMs = maxValidTs(bucket.lastVisitedAtMs, vista.savedAt);
    const gen = resolveGeneratorStatus(bucket.generatorId, knownGenerators);
    const url = norm.path ?? buildCanonicalHistoryLink({ ringSlug: slug, context });
    addItem(bucket, {
      id: `vista:${vista.id}`,
      dedupKey: `vista:${vista.id}`,
      category: 'photos',
      kind: 'photo',
      title: vista.label,
      summary: `Saved vista${vista.sector ? ` · ${vista.sector}` : ''}`,
      source: 'vista-bookmarks',
      author: 'local',
      recordedAtMs: vista.savedAt,
      sectorCode: vista.sector ?? norm.sectorCode,
      pos: null,
      pinned: true,
      canonicalUrl: url,
      travelTarget: buildTravelTarget({
        label: vista.label,
        ringIdentityId: bucket.ringIdentityId,
        ringKey: bucket.ringKey,
        ringSlug: bucket.ringSlug,
        ringName: bucket.displayName,
        context,
        generatorId: bucket.generatorId,
        generatorLabel: gen.label,
        generatorAvailable: gen.available,
        canonicalUrl: url,
        pos: null,
        sectorCode: vista.sector ?? norm.sectorCode,
      }),
      photo: { key: `vista:${vista.id}`, imageStatus: 'unloaded' },
    });
  }

  // 12. Day Postcards (`arcward-day-postcards`)
  for (const photo of raw.dayPostcards ?? []) {
    const norm = normalizeCanonicalPath(photo.url);
    const slug = norm.ringSlug ?? slugifyRingName(photo.ringName ?? `daily-${photo.date}`);
    const context: HistoryContextMode = norm.context ?? 'private';
    const matchedKey =
      photo.ringKey ?? slugToRingKeys.get(slug)?.[0] ?? `ring-v1:${slug}:${photo.date}`;
    const bucket = getOrCreateBucket({
      ringKey: matchedKey,
      context,
      ringSlug: slug,
      ringName: photo.ringName ?? `Daily Ring ${photo.date}`,
      generatorId: photo.generatorId ?? norm.generatorId ?? undefined,
      source: 'day-postcards',
    });
    bucket.lastVisitedAtMs = maxValidTs(bucket.lastVisitedAtMs, photo.savedAtMs);
    const gen = resolveGeneratorStatus(bucket.generatorId, knownGenerators);
    const url = norm.path ?? buildCanonicalHistoryLink({ ringSlug: slug, context });
    const title = photo.caption || `Postcard (${photo.date})`;
    addItem(bucket, {
      id: `dp:${photo.key}`,
      dedupKey: `dp:${photo.key}`,
      category: 'photos',
      kind: 'photo',
      title,
      summary: photo.imageAvailable
        ? `${photo.width}×${photo.height} · ${photo.date}`
        : 'Photo file deleted or unavailable (coordinates preserved)',
      source: 'day-postcards',
      author: photo.author || 'local',
      recordedAtMs: photo.savedAtMs,
      sectorCode: norm.sectorCode,
      pos: null,
      pinned: false,
      canonicalUrl: url,
      travelTarget: buildTravelTarget({
        label: title,
        ringIdentityId: bucket.ringIdentityId,
        ringKey: bucket.ringKey,
        ringSlug: bucket.ringSlug,
        ringName: bucket.displayName,
        context,
        generatorId: bucket.generatorId,
        generatorLabel: gen.label,
        generatorAvailable: gen.available,
        canonicalUrl: url,
        pos: null,
        sectorCode: norm.sectorCode,
      }),
      photo: {
        key: photo.key,
        date: photo.date,
        index: photo.index,
        mime: photo.mime,
        width: photo.width,
        height: photo.height,
        imageStatus: photo.imageAvailable ? 'available' : 'missing',
      },
    });
  }

  // 13. Gear (`arcward.gear.v1.<ringKey>`) — reliable parked vehicle + beacons ONLY when recorded.
  for (const gear of raw.gearRecords ?? []) {
    const bucket = getOrCreateBucket({
      ringKey: gear.ringKey,
      context: gear.context,
      ringSlug: gear.ringSlug,
      ringName: gear.ringName,
      generatorId: gear.generatorId,
      source: 'gear',
    });
    const gen = resolveGeneratorStatus(bucket.generatorId, knownGenerators);
    const url = buildCanonicalHistoryLink({
      ringSlug: bucket.ringSlug,
      context: bucket.context,
      generatorId: bucket.generatorId,
    });
    if (gear.parkedVehicle && bucket.vehicle?.status !== 'current') {
      const pv = gear.parkedVehicle;
      bucket.vehicle = {
        kind: pv.kind,
        label: vehicleLabel(pv.kind, pv.label),
        status: 'last-seen',
        reliability: 'reliable',
        source: 'gear',
        ringIdentityId: bucket.ringIdentityId,
        sectorCode: pv.sectorCode ?? null,
        pos: pv.pos,
        observedAtMs: pv.observedAtMs ?? null,
        canonicalUrl: url,
      };
    }
    for (const beacon of gear.beacons) {
      addItem(bucket, {
        id: `beacon:${beacon.id}`,
        dedupKey: `beacon:${beacon.id}`,
        category: 'sites',
        kind: 'site',
        title: beacon.label,
        summary: 'Deployed shelter beacon',
        source: 'gear',
        author: 'local',
        recordedAtMs: null,
        sectorCode: null,
        pos: beacon.pos,
        pinned: true,
        canonicalUrl: url,
        travelTarget: buildTravelTarget({
          label: beacon.label,
          ringIdentityId: bucket.ringIdentityId,
          ringKey: bucket.ringKey,
          ringSlug: bucket.ringSlug,
          ringName: bucket.displayName,
          context: bucket.context,
          generatorId: bucket.generatorId,
          generatorLabel: gen.label,
          generatorAvailable: gen.available,
          canonicalUrl: url,
          pos: beacon.pos,
          sectorCode: null,
        }),
      });
    }
  }

  // 14. Universe rings (`arcward.universe.v1`)
  for (const uni of raw.universeRings ?? []) {
    if (!uni.discovered) continue;
    const norm = normalizeCanonicalPath(uni.address);
    const slug = norm.ringSlug ?? slugifyRingName(uni.id);
    const context: HistoryContextMode = norm.context ?? 'private';
    const matchedKey = uni.ringKey ?? slugToRingKeys.get(slug)?.[0] ?? `ring-v1:${slug}:0`;
    getOrCreateBucket({
      ringKey: matchedKey,
      context,
      ringSlug: slug,
      ringName: uni.name,
      generatorId: uni.generatorId ?? norm.generatorId ?? undefined,
      source: 'system-space',
    });
  }
}

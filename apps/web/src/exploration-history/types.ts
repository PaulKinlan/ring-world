// Data contracts & canonical source ownership map for the unified multi-ring Exploration History (#5983).
import type { RingPos } from '@arcward/core';

/** Context distinguishing personal solo visits (`/r/`) from shared-world visits (`/w/`). */
export type HistoryContextMode = 'private' | 'shared';

/** Filter categories matching #5983 product shape. */
export type HistoryCategoryFilter = 'all' | 'species' | 'sites' | 'photos' | 'open-leads';

export const HISTORY_CATEGORY_FILTERS: readonly {
  readonly id: HistoryCategoryFilter;
  readonly label: string;
}[] = Object.freeze([
  { id: 'all', label: 'All' },
  { id: 'species', label: 'Species' },
  { id: 'sites', label: 'Sites' },
  { id: 'photos', label: 'Photos' },
  { id: 'open-leads', label: 'Open leads' },
]);

/** Source store keys documented and indexed (read-only federation, never duplicated as mutable state). */
export type HistorySourceId =
  | 'atlas-store'
  | 'field-journal'
  | 'expedition-journal'
  | 'fast-travel'
  | 'ring-atlas'
  | 'waypoints'
  | 'field-guide'
  | 'fauna'
  | 'ring-codex'
  | 'lore-decoder'
  | 'vista-bookmarks'
  | 'day-postcards'
  | 'gear'
  | 'system-space'
  | 'live-session';

export interface HistorySourceOwnershipSpec {
  readonly source: HistorySourceId;
  readonly ownerDir: string;
  readonly storageArea: 'idb' | 'opfs' | 'local' | 'memory';
  readonly storageName: string;
  readonly scope: 'per-ring' | 'global' | 'per-day' | 'live';
  readonly ownsFacts: readonly string[];
}

/** Authoritative ownership map documenting which existing store owns each fact (#5983). */
export const EXPLORATION_SOURCE_OWNERSHIP: readonly HistorySourceOwnershipSpec[] = Object.freeze([
  {
    source: 'atlas-store',
    ownerDir: 'apps/web/src/atlas-store',
    storageArea: 'idb',
    storageName: 'arcward-atlas (rings)',
    scope: 'per-ring',
    ownsFacts: ['survey-entry-count', 'visited-sectors', 'atlas-saved-at'],
  },
  {
    source: 'field-journal',
    ownerDir: 'apps/web/src/journal',
    storageArea: 'idb',
    storageName: 'arcward-field-journal-v1 / OPFS arcward-field-journal',
    scope: 'per-ring',
    ownsFacts: ['discoveries', 'glyph-observations', 'survey-poses', 'entry-author', 'pinned'],
  },
  {
    source: 'expedition-journal',
    ownerDir: 'apps/web/src/expedition-journal',
    storageArea: 'local',
    storageName: 'arcward.journal.v1',
    scope: 'per-ring',
    ownsFacts: ['world-name', 'generator-id', 'habitat-class', 'odometry', 'travel-notes'],
  },
  {
    source: 'fast-travel',
    ownerDir: 'apps/web/src/fast-travel',
    storageArea: 'local',
    storageName: 'arcward.fasttravel.v1',
    scope: 'per-ring',
    ownsFacts: ['jump-history', 'scenic-bookmarks', 'last-visit-pose'],
  },
  {
    source: 'ring-atlas',
    ownerDir: 'apps/web/src/ring-atlas',
    storageArea: 'local',
    storageName: 'arcward.atlas.v1',
    scope: 'global',
    ownsFacts: ['ring-atlas-bookmarks', 'private-vs-shared-path-kind'],
  },
  {
    source: 'waypoints',
    ownerDir: 'apps/web/src/waypoints',
    storageArea: 'local',
    storageName: 'arcward.waypoints.v1:<ringName>:<ringClass>',
    scope: 'per-ring',
    ownsFacts: ['custom-pins'],
  },
  {
    source: 'field-guide',
    ownerDir: 'apps/web/src/field-guide',
    storageArea: 'local',
    storageName: 'arcward.fieldguide.v1',
    scope: 'global',
    ownsFacts: ['naturalist-milestones'],
  },
  {
    source: 'fauna',
    ownerDir: 'apps/web/src/fauna',
    storageArea: 'local',
    storageName: 'arcward.fauna.sightings.v1',
    scope: 'per-ring',
    ownsFacts: ['discovered-species-indices'],
  },
  {
    source: 'ring-codex',
    ownerDir: 'apps/web/src/ring-codex',
    storageArea: 'local',
    storageName: 'arcward.ring-codex.discoveries.v1',
    scope: 'per-ring',
    ownsFacts: ['landmark-discoveries'],
  },
  {
    source: 'lore-decoder',
    ownerDir: 'apps/web/src/lore-decoder',
    storageArea: 'local',
    storageName: 'arcward:lore-decoder:<ringKey>',
    scope: 'per-ring',
    ownsFacts: ['glyph-sighting-counts', 'decoded-concepts', 'open-lore-leads'],
  },
  {
    source: 'vista-bookmarks',
    ownerDir: 'packages/ui/src/panels/share',
    storageArea: 'local',
    storageName: 'arcward.vista-bookmarks.v1',
    scope: 'global',
    ownsFacts: ['saved-vista-links'],
  },
  {
    source: 'day-postcards',
    ownerDir: 'apps/web/src/ring-of-the-day',
    storageArea: 'idb',
    storageName: 'arcward-day-postcards (days)',
    scope: 'per-day',
    ownsFacts: ['postcard-thumbnails', 'photo-pose-url'],
  },
  {
    source: 'gear',
    ownerDir: 'apps/web/src/gear',
    storageArea: 'local',
    storageName: 'arcward.gear.v1.<ringKey>',
    scope: 'per-ring',
    ownsFacts: ['deployed-beacons', 'equipped-suit-tier', 'repaired-transit'],
  },
  {
    source: 'system-space',
    ownerDir: 'apps/web/src/system-space',
    storageArea: 'local',
    storageName: 'arcward.universe.v1',
    scope: 'global',
    ownsFacts: ['ring-title', 'ring-class', 'canonical-ring-address'],
  },
  {
    source: 'live-session',
    ownerDir: 'apps/web/src',
    storageArea: 'memory',
    storageName: 'active-app-session',
    scope: 'live',
    ownsFacts: ['current-ring-occupancy', 'live-vehicle-telemetry'],
  },
]);

export type HistoryVehicleKind = 'suit' | 'flycycle' | 'ship' | 'glider';

/** Strict distinction between persisted historical sightings and presently occupied craft (#5983). */
export interface HistoryVehicleRecord {
  readonly kind: HistoryVehicleKind;
  readonly label: string;
  readonly status: 'current' | 'last-seen';
  readonly reliability: 'reliable';
  readonly source: HistorySourceId;
  readonly ringIdentityId: string;
  readonly sectorCode: string | null;
  readonly pos: RingPos | null;
  readonly observedAtMs: number | null;
  readonly canonicalUrl: string;
}

export type HistoryRecordKind = 'site' | 'discovery' | 'species' | 'photo' | 'open-lead' | 'note';

export type HistoryImageStatus = 'available' | 'missing' | 'unloaded';

export interface HistoryTravelTarget {
  readonly label: string;
  readonly ringIdentityId: string;
  readonly ringKey: string;
  readonly ringSlug: string;
  readonly ringName: string;
  readonly context: HistoryContextMode;
  readonly generatorId: string;
  readonly generatorLabel: string;
  readonly generatorAvailable: boolean;
  readonly canonicalUrl: string;
  readonly destinationSummary: string;
  readonly pos: RingPos | null;
  readonly sectorCode: string | null;
}

export interface UnifiedHistoryItem {
  /** Stable composite deduplication identifier. */
  readonly id: string;
  readonly dedupKey: string;
  readonly category: Exclude<HistoryCategoryFilter, 'all'>;
  readonly kind: HistoryRecordKind;
  readonly title: string;
  readonly summary: string;
  readonly source: HistorySourceId;
  /** Preserved authorship for imported or local records (`'local'`, player handle, `'imported'`). */
  readonly author: string;
  /** Epoch ms when reliable, or `null` when absent (rendered as `'Unknown time'`, never fabricated). */
  readonly recordedAtMs: number | null;
  readonly sectorCode: string | null;
  readonly pos: RingPos | null;
  readonly pinned: boolean;
  readonly canonicalUrl: string;
  readonly travelTarget: HistoryTravelTarget;
  /** Photo / postcard on-demand thumbnail metadata (optional). */
  readonly photo?: {
    readonly key: string;
    readonly date?: string;
    readonly index?: number;
    readonly mime?: string;
    readonly width?: number;
    readonly height?: number;
    readonly imageStatus: HistoryImageStatus;
  };
  /** Unfinished clue metadata (`category === 'open-lead'`). */
  readonly lead?: {
    readonly conceptId: string;
    readonly sightings: number;
    readonly requiredSightings: number;
  };
}

export interface UnifiedRingRecord {
  /** `${canonicalRingKey}::${context}` so same-named & private/shared rings never collide. */
  readonly ringIdentityId: string;
  readonly ringKey: string;
  readonly ringSlug: string;
  readonly displayName: string;
  /** Disambiguator when two visited rings share the same human name. */
  readonly disambiguator: string;
  readonly context: HistoryContextMode;
  readonly generatorId: string;
  readonly generatorLabel: string;
  readonly generatorAvailable: boolean;
  readonly generatorFallbackNote: string | null;
  /** Epoch ms of last meaningful visit, or `null` when timestamp is unknown. */
  readonly lastVisitedAtMs: number | null;
  readonly lastVisitSummary: string;
  /** Only populated when a reliable persisted or live vehicle record exists. */
  readonly vehicle: HistoryVehicleRecord | null;
  readonly returnTarget: HistoryTravelTarget;
  readonly counts: {
    readonly sites: number;
    readonly species: number;
    readonly photos: number;
    readonly openLeads: number;
    readonly total: number;
  };
  readonly items: readonly UnifiedHistoryItem[];
  readonly sources: readonly HistorySourceId[];
}

export interface HistorySectionError {
  readonly source: HistorySourceId;
  readonly message: string;
}

/** Raw per-source records gathered asynchronously/lazily without a second mutable journal store. */
export interface ExplorationRawSnapshot {
  readonly currentSession?: {
    readonly ringKey: string;
    readonly ringSlug: string;
    readonly ringName: string;
    readonly context: HistoryContextMode;
    readonly generatorId: string;
    readonly canonicalUrl?: string;
    readonly pos?: RingPos | null;
    readonly vehicle?: {
      readonly kind: HistoryVehicleKind;
      readonly label?: string;
      readonly pos?: RingPos | null;
      readonly sectorCode?: string | null;
      readonly observedAtMs?: number | null;
    } | null;
  } | null;
  readonly atlasRings?: readonly RawAtlasRingInfo[];
  readonly fieldJournals?: readonly RawFieldJournalInfo[];
  readonly expeditionJournal?: RawExpeditionJournalInfo | null;
  readonly fastTravel?: RawFastTravelInfo | null;
  readonly ringAtlasBookmarks?: readonly RawRingAtlasBookmarkInfo[];
  readonly customWaypoints?: readonly RawWaypointRingGroup[];
  readonly fieldGuide?: RawFieldGuideInfo | null;
  readonly faunaSightings?: readonly RawFaunaRingSightings[];
  readonly ringCodex?: readonly RawRingCodexInfo[];
  readonly loreDecoder?: readonly RawLoreDecoderInfo[];
  readonly vistaBookmarks?: readonly RawVistaBookmarkInfo[];
  readonly dayPostcards?: readonly RawDayPostcardMeta[];
  readonly gearRecords?: readonly RawGearInfo[];
  readonly universeRings?: readonly RawUniverseRingInfo[];
  readonly sectionErrors?: readonly HistorySectionError[];
}

export interface RawAtlasRingInfo {
  readonly ringKey: string;
  readonly ringSlug?: string;
  readonly ringName?: string;
  readonly generatorId?: string;
  readonly context?: HistoryContextMode;
  readonly entries: number;
  readonly savedAtMs: number | null;
}

export interface RawFieldJournalInfo {
  readonly ringKey: string;
  readonly ringSlug?: string;
  readonly ringName?: string;
  readonly generatorId?: string;
  readonly context?: HistoryContextMode;
  readonly visitedProvinces: readonly number[];
  readonly entries: readonly {
    readonly id: string;
    readonly seq: number;
    readonly kind: string;
    readonly pos: RingPos;
    readonly yawRad?: number;
    readonly pitchRad?: number;
    readonly sectorCode: string;
    readonly elevationM: number;
    readonly distanceM?: number;
    readonly tags: readonly string[];
    readonly glyph: string | null;
    readonly simTimeS: number;
    readonly recordedAtMs?: number | null;
    readonly pinned: boolean;
    readonly author: string;
    readonly note?: string;
    readonly vehicleKind?: HistoryVehicleKind;
  }[];
}

export interface RawExpeditionJournalInfo {
  readonly rings: readonly {
    readonly ringKey: string;
    readonly ringSlug?: string;
    readonly worldName: string;
    readonly generatorId: string;
    readonly habitatClass: string;
    readonly context?: HistoryContextMode;
    readonly walkDistanceM: number;
    readonly flightDistanceM: number;
    readonly timeExploringS: number;
    readonly milestones: Readonly<Record<string, number>>;
  }[];
  readonly entries: readonly {
    readonly id: string;
    readonly ringKey: string;
    readonly worldName: string;
    readonly createdAtMs: number | null;
    readonly note: string;
    readonly pinned: boolean;
    readonly generator: string;
    readonly habitatClass: string;
    readonly stripLabel: string | null;
    readonly posS: number;
    readonly posU: number;
    readonly altitudeM: number;
    readonly mode: string;
    readonly deepLinkUrl?: string;
    readonly author?: string;
    readonly context?: HistoryContextMode;
  }[];
}

export interface RawFastTravelInfo {
  readonly rings: readonly {
    readonly ringKey: string;
    readonly ringSlug?: string;
    readonly ringName?: string;
    readonly generatorId?: string;
    readonly context?: HistoryContextMode;
    readonly history: readonly {
      readonly id: string;
      readonly label: string;
      readonly pos: RingPos;
      readonly mode: string;
      readonly visitedAtMs: number | null;
    }[];
    readonly bookmarks: readonly {
      readonly id: string;
      readonly label: string;
      readonly pos: RingPos;
      readonly createdAtMs: number | null;
    }[];
  }[];
}

export interface RawRingAtlasBookmarkInfo {
  readonly id: string;
  readonly ringKey: string;
  readonly pathKind: '/r' | '/w';
  readonly s: number;
  readonly u: number;
  readonly h: number;
  readonly yaw?: number;
  readonly pitch?: number;
  readonly label: string;
  readonly createdAt: number | null;
  readonly ringName?: string;
  readonly generatorId?: string;
}

export interface RawWaypointRingGroup {
  readonly ringKey?: string;
  readonly ringName: string;
  readonly ringClass?: string;
  readonly context?: HistoryContextMode;
  readonly pins: readonly {
    readonly id: string;
    readonly name: string;
    readonly summary: string;
    readonly pos: RingPos;
    readonly createdAtMs: number | null;
  }[];
}

export interface RawFieldGuideInfo {
  readonly ringKey?: string;
  readonly unlockedIds: readonly string[];
  readonly updatedAtMs?: number | null;
}

export interface RawFaunaRingSightings {
  readonly ringKey: string;
  readonly ringSlug?: string;
  readonly ringName?: string;
  readonly generatorId?: string;
  readonly context?: HistoryContextMode;
  readonly speciesIds: readonly number[];
  readonly speciesLabels?: Readonly<Record<string, string>>;
  readonly observedAtMs?: number | null;
}

export interface RawRingCodexInfo {
  readonly ringKey: string;
  readonly ringSlug?: string;
  readonly ringName?: string;
  readonly generatorId?: string;
  readonly context?: HistoryContextMode;
  readonly landmarks: readonly {
    readonly id: string;
    readonly name?: string;
    readonly worldS: number;
    readonly discoveredAtMs?: number | null;
  }[];
}

export interface RawLoreDecoderInfo {
  readonly ringKey: string;
  readonly ringSlug?: string;
  readonly ringName?: string;
  readonly generatorId?: string;
  readonly context?: HistoryContextMode;
  readonly sightings: Readonly<Record<string, number>>;
  readonly decoded: readonly string[];
  readonly studiedSites: readonly string[];
}

export interface RawVistaBookmarkInfo {
  readonly id: string;
  readonly label: string;
  readonly path: string;
  readonly ring: string;
  readonly ringClass: string;
  readonly sector?: string;
  readonly savedAt: number | null;
  readonly ringKey?: string;
  readonly generatorId?: string;
}

export interface RawDayPostcardMeta {
  readonly key: string;
  readonly date: string;
  readonly index: number;
  readonly url: string;
  readonly mime: string;
  readonly width: number;
  readonly height: number;
  readonly savedAtMs: number | null;
  readonly imageAvailable: boolean;
  readonly ringKey?: string;
  readonly ringName?: string;
  readonly generatorId?: string;
  readonly author?: string;
  readonly caption?: string;
}

export interface RawGearInfo {
  readonly ringKey: string;
  readonly ringSlug?: string;
  readonly ringName?: string;
  readonly generatorId?: string;
  readonly context?: HistoryContextMode;
  readonly equippedSuit: string;
  readonly beacons: readonly {
    readonly id: string;
    readonly label: string;
    readonly pos: RingPos;
    readonly deployedAtS: number;
  }[];
  readonly parkedVehicle?: {
    readonly kind: HistoryVehicleKind;
    readonly label?: string;
    readonly pos: RingPos;
    readonly sectorCode?: string;
    readonly observedAtMs?: number | null;
  } | null;
}

export interface RawUniverseRingInfo {
  readonly id: string;
  readonly name: string;
  readonly ringClass: string;
  readonly address: string;
  readonly discovered: boolean;
  readonly ringKey?: string;
  readonly generatorId?: string;
}

export interface ExplorationHistoryIndex {
  readonly rings: readonly UnifiedRingRecord[];
  readonly sectionErrors: readonly HistorySectionError[];
  readonly builtAtMs: number;
}

/** Lazy loader for photograph bytes so first paint never touches binary thumbnail blobs. */
export type HistoryPhotoLoader = (photo: NonNullable<UnifiedHistoryItem['photo']>) => Promise<{
  readonly available: boolean;
  readonly objectUrl?: string;
  readonly reason?: string;
}>;

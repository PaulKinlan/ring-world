import { type RingPos, TILE_BASE_M } from '@arcward/core';

export const FAST_TRAVEL_STORAGE_KEY = 'arcward.fasttravel.v1';
export const MAX_FAST_TRAVEL_STORAGE_BYTES = 131_072;
export const MAX_FAST_TRAVEL_STORED_RINGS = 64;
export const FAST_TRAVEL_SWOOP_DURATION_MS = 1_200;
export const FAST_TRAVEL_MAX_BOOKMARKS_PER_RING = 24;
export const FAST_TRAVEL_MAX_NAME_LEN = 48;
export const FAST_TRAVEL_MAX_HISTORY = 6;
export const FAST_TRAVEL_MAX_BREADCRUMB = 5;
export const FAST_TRAVEL_BEACON_EVENT = 'arcward:gear-beacon-deployed';
export const FAST_TRAVEL_RELAY_EVENT = 'arcward:transit-relay-repaired';

export type FastTravelCategoryId =
  | 'all'
  | 'habitats'
  | 'oceans-ice'
  | 'peaks-canyons'
  | 'arid-volcanic'
  | 'lush-wetlands';

export interface FastTravelCategoryMeta {
  readonly id: FastTravelCategoryId;
  readonly label: string;
}

export const FAST_TRAVEL_CATEGORIES: readonly FastTravelCategoryMeta[] = Object.freeze([
  { id: 'all', label: 'All' },
  { id: 'habitats', label: 'Habitats' },
  { id: 'oceans-ice', label: 'Oceans & Ice' },
  { id: 'peaks-canyons', label: 'Peaks & Canyons' },
  { id: 'arid-volcanic', label: 'Arid & Volcanic' },
  { id: 'lush-wetlands', label: 'Lush & Wetlands' },
]);

export interface FastTravelGeneratorMeta {
  readonly id: string;
  readonly name: string;
  readonly category: Exclude<FastTravelCategoryId, 'all'>;
}

export const FAST_TRAVEL_GENERATOR_CATALOG: readonly FastTravelGeneratorMeta[] = Object.freeze([
  { id: 'ring-v1', name: 'Classic Open Ring', category: 'habitats' },
  { id: 'oneill-habitat-v1', name: "O'Neill Cylinder", category: 'habitats' },
  { id: 'topopolis-v1', name: 'Topopolis', category: 'habitats' },
  { id: 'oneill-banded-v1', name: "O'Neill 3+3 Banded", category: 'habitats' },
  { id: 'archipelago-v1', name: 'Archipelago Sea', category: 'oceans-ice' },
  { id: 'alpine-fjord-v1', name: 'Alpine Fjords', category: 'oceans-ice' },
  { id: 'coral-atoll-v1', name: 'Coral Atolls', category: 'oceans-ice' },
  { id: 'glacial-icecap-v1', name: 'Glacial Icecap', category: 'oceans-ice' },
  { id: 'glacial-lagoons-v1', name: 'Iceberg Glacial Lagoons', category: 'oceans-ice' },
  { id: 'sea-stacks-v1', name: 'Sea Stacks', category: 'oceans-ice' },
  { id: 'bioluminescent-fjords-v1', name: 'Bioluminescent Fjords', category: 'oceans-ice' },
  { id: 'canyon-rift-v1', name: 'Canyon Rift', category: 'peaks-canyons' },
  { id: 'fist-of-god-v1', name: 'Caldera Impact Spire', category: 'peaks-canyons' },
  { id: 'karst-towers-v1', name: 'Karst Towers', category: 'peaks-canyons' },
  { id: 'mesa-buttes-v1', name: 'Mesa Buttes', category: 'peaks-canyons' },
  { id: 'basalt-columns-v1', name: 'Basalt Columns', category: 'peaks-canyons' },
  { id: 'volcanic-caldera-v1', name: 'Volcanic Calderas', category: 'arid-volcanic' },
  { id: 'desert-dunes-v1', name: 'Desert Dunes', category: 'arid-volcanic' },
  { id: 'salt-flats-v1', name: 'Salar Salt Flats', category: 'arid-volcanic' },
  { id: 'badlands-hoodoos-v1', name: 'Painted Badlands & Hoodoos', category: 'arid-volcanic' },
  { id: 'obsidian-steppes-v1', name: 'Obsidian Steppes', category: 'arid-volcanic' },
  { id: 'terraced-garden-v1', name: 'Terraced Gardens', category: 'lush-wetlands' },
  { id: 'braided-delta-v1', name: 'Braided Delta', category: 'lush-wetlands' },
  { id: 'cloud-forest-v1', name: 'Tepui Cloud Forest', category: 'lush-wetlands' },
  { id: 'limestone-cenotes-v1', name: 'Limestone Cenotes', category: 'lush-wetlands' },
  { id: 'mangrove-deltas-v1', name: 'Mangrove Deltas', category: 'lush-wetlands' },
  { id: 'redwood-calderas-v1', name: 'Redwood Calderas', category: 'lush-wetlands' },
]);

const GENERATOR_META_BY_ID = new Map<string, FastTravelGeneratorMeta>(
  FAST_TRAVEL_GENERATOR_CATALOG.map((entry) => [entry.id, entry]),
);

/** True iff `id` matches a curated generator entry in `FAST_TRAVEL_GENERATOR_CATALOG` (case-insensitive). */
export function hasCuratedFastTravelGenerator(id: string | undefined): boolean {
  const key = typeof id === 'string' ? id.trim().toLowerCase() : '';
  return key.length > 0 && GENERATOR_META_BY_ID.has(key);
}

function titleCaseGeneratorId(id: string): string {
  const cleaned = id
    .replace(/-v\d+$/i, '')
    .split(/[-_\s]+/)
    .filter(Boolean);
  if (cleaned.length === 0) return 'Open Ring';
  return cleaned.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
}

/** Resolves human-readable name & biome category for any built-in (26/26) or future (27+) generator ID. */
export function getFastTravelGeneratorMeta(id: string | undefined): FastTravelGeneratorMeta {
  const raw = typeof id === 'string' && id.trim() ? id.trim() : 'ring-v1';
  const normalized = raw.toLowerCase();
  const found = GENERATOR_META_BY_ID.get(normalized);
  if (found) return found;
  return { id: raw, name: titleCaseGeneratorId(raw), category: 'habitats' };
}

export const TWO_PI = 2 * Math.PI;
export const INV_TILE_BASE = 1 / TILE_BASE_M;
export const WALK_EYE_CLEARANCE_M = 1.85;
export const FLY_WATER_CLEARANCE_M = 48;
export const ARC_GROUND_CLEARANCE_M = 14;
export const SPINWARD_HOP_M = 25_000;
export const CYLINDER_ARRIVAL_MAX_ALT_FRAC = 0.85;

export type FastTravelMode = 'walk' | 'fly';

export type ArrivalProfileId = 'walk' | 'low-cruise' | 'high-soar' | 'vista';

export interface ArrivalProfileMeta {
  readonly id: ArrivalProfileId;
  readonly label: string;
  readonly aglM: number;
  readonly mode: FastTravelMode;
}

export const FAST_TRAVEL_ARRIVAL_PROFILES: readonly ArrivalProfileMeta[] = Object.freeze([
  { id: 'walk', label: 'Ground Walk', aglM: WALK_EYE_CLEARANCE_M, mode: 'walk' },
  { id: 'low-cruise', label: 'Low Cruise 180 m', aglM: 180, mode: 'fly' },
  { id: 'high-soar', label: 'High Soar 750 m', aglM: 750, mode: 'fly' },
  { id: 'vista', label: 'Vista 1,800 m', aglM: 1_800, mode: 'fly' },
]);

export interface FastTravelHistoryEntry {
  readonly id: string;
  readonly label: string;
  readonly pos: RingPos;
  readonly look: readonly [number, number];
  readonly mode: FastTravelMode;
  readonly visitedAtMs: number;
}

export interface OneillWarpGuardResult {
  readonly pose: FastTravelPose;
  readonly nudgedFromWindow: boolean;
  readonly stripNumber: number;
  readonly totalLandStrips: number;
  readonly groundH: number;
}

export type ScenicDestinationKind =
  | 'coastline'
  | 'peak'
  | 'valley'
  | 'spinward-hop'
  | 'axial-core'
  | 'opposite-strip'
  | 'land-strip'
  | 'curated'
  | 'shelter-beacon'
  | 'transit-relay'
  | 'bookmark';

export interface GeneratorCuratedSpot {
  readonly id: string;
  readonly label: string;
  readonly tagline: string;
  readonly sFrac: number;
  readonly uFrac: number;
  readonly preferredAglM: number;
  readonly look: readonly [number, number];
  readonly preferFly?: boolean;
}

export interface ParsedWarpImport {
  readonly pose: FastTravelPose;
  readonly label: string;
  readonly source: 'query' | 'address' | 'coords';
  readonly nudgedFromWindow: boolean;
  readonly stripNumber: number;
  readonly totalLandStrips: number;
  readonly clampedCeiling: boolean;
  readonly groundH: number;
}

export type ParseFastTravelImportResult =
  | { readonly ok: true; readonly result: ParsedWarpImport }
  | { readonly ok: false; readonly error: string };

export interface FastTravelPose {
  readonly pos: RingPos;
  readonly look: readonly [number, number];
  readonly mode: FastTravelMode;
}

export interface ScenicDestination {
  readonly id: string;
  readonly kind: ScenicDestinationKind;
  readonly label: string;
  readonly subtitle: string;
  readonly pos: RingPos;
  readonly look: readonly [number, number];
  readonly mode: FastTravelMode;
  readonly groundH: number;
  readonly distanceM: number;
}

export interface FastTravelBookmark {
  readonly id: string;
  readonly name: string;
  readonly ringKey: string;
  readonly pos: RingPos;
  readonly look: readonly [number, number];
  readonly mode: FastTravelMode;
  readonly savedAtMs: number;
}

export type HeightSampler = (ts0: number, s: number, u: number) => number;

export interface FastTravelKeyEvent {
  readonly altKey: boolean;
  readonly shiftKey: boolean;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly code: string;
  readonly repeat?: boolean;
  readonly defaultPrevented?: boolean;
  readonly isComposing?: boolean;
  readonly keyCode?: number;
}

/**
 * Collision-free hotkey guard: strictly unmodified-except-Alt+Shift `Alt+Shift+2` (`Digit2`),
 * rejecting bare `2`, `Shift+2`, `repeat`, `defaultPrevented`, and IME (`isComposing` / `keyCode === 229`).
 */
export function shouldToggleFastTravelKey(e: FastTravelKeyEvent | null | undefined): boolean {
  if (!e || typeof e !== 'object') return false;
  if (e.defaultPrevented || e.repeat || e.isComposing || e.keyCode === 229) return false;
  return e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey && e.code === 'Digit2';
}

/**
 * Returns O'Neill Option B land/window pair count (`3` for `bands: 6`, odd `bands: 3`, or
 * defaulted/non-finite `bands` on `ends === 'caps'` + `oneill-banded-v1`), or `0` on open rings
 * and explicit Option A (`bands <= 1`).
 */

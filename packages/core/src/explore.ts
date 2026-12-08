// Explore-loop contracts (task `contract-explore`, design 20): notable features,
// discoveries, waypoints and atlas snapshots. Types, stable ids and canonical ref keys only.
import type { RingPos } from './coords.ts';
import type { RingKey } from './ring-spec.ts';

/**
 * Landform and viewpoint kinds reported as notable features (design 20).
 * Life, builders' works and sky events join through their own systems.
 */
export type FeatureKind = 'peak' | 'ridge' | 'canyon' | 'basin' | 'vista' | 'shore' | 'waterfall';

/** Stable numeric id for each feature kind. Never renumber; only add. */
export const FEATURE_KIND_IDS = {
  peak: 0,
  ridge: 1,
  canyon: 2,
  basin: 3,
  vista: 4,
  shore: 5,
  waterfall: 6,
} as const satisfies Record<FeatureKind, number>;

/** A notable landform or viewpoint inside a sector. */
export interface Feature {
  /** Unique inside its sector and stable for a given ring key. */
  id: number;
  kind: FeatureKind;
  pos: RingPos;
  /** Notability score, 0 to 1. */
  score: number;
  /** Radius in metres inside which standing counts as arriving. */
  sizeM: number;
  /** Deterministic seed fed to `@arcward/address`'s feature name generator. */
  nameSeed: number;
}

/** All notable features ranked for a single address sector. */
export interface SectorFeatures {
  ringKey: RingKey;
  /** Sector index along the ring, matching `@arcward/address`. */
  i: number;
  /** Sector index across the ring (may be negative), matching `@arcward/address`. */
  j: number;
  /** Sorted by `score`, best first. */
  features: Feature[];
}

/** Stable reference to a feature within its ring (`i`, `j` sector indices and sector-local `id`). */
export type FeatureRef = {
  i: number;
  j: number;
  id: number;
};

const FEATURE_REF_KEY_RE = /^(0|-?[1-9]\d*)\/(0|-?[1-9]\d*)\/(0|-?[1-9]\d*)$/;

/**
 * Canonical text form of a `FeatureRef` (`i/j/id`, matching `tileKeyString`), used as the
 * single storage and map key. Requires safe integers (including negative `j`) so every
 * formatted key round-trips losslessly through `parseFeatureRefKey`.
 */
export function featureRefKey(ref: FeatureRef): string {
  const { i, j, id } = ref;
  if (!Number.isSafeInteger(i) || !Number.isSafeInteger(j) || !Number.isSafeInteger(id)) {
    throw new RangeError(`FeatureRef fields must be safe integers, got (${i}, ${j}, ${id})`);
  }
  return `${i + 0}/${j + 0}/${id + 0}`;
}

/** Inverse of `featureRefKey`. Returns `null` for malformed, non-canonical or out-of-range keys. */
export function parseFeatureRefKey(key: string): FeatureRef | null {
  const match = FEATURE_REF_KEY_RE.exec(key);
  if (!match) return null;
  const i = Number(match[1]);
  const j = Number(match[2]);
  const id = Number(match[3]);
  if (!Number.isSafeInteger(i) || !Number.isSafeInteger(j) || !Number.isSafeInteger(id)) {
    return null;
  }
  return { i, j, id };
}

const SECTOR_KEY_RE = /^(0|-?[1-9]\d*)\/(0|-?[1-9]\d*)$/;

/**
 * Canonical text form of a sector index pair (`i/j`, matching `featureRefKey`), used as the
 * storage and set key for `AtlasSnapshot.visitedSectors`. Requires safe integers (including
 * negative `j`) so every formatted key round-trips losslessly through `parseSectorKey`.
 */
export function sectorKey(i: number, j: number): string {
  if (!Number.isSafeInteger(i) || !Number.isSafeInteger(j)) {
    throw new RangeError(`Sector indices must be safe integers, got (${i}, ${j})`);
  }
  return `${i + 0}/${j + 0}`;
}

/** Inverse of `sectorKey`. Returns `null` for malformed, non-canonical or out-of-range keys. */
export function parseSectorKey(key: string): { i: number; j: number } | null {
  const match = SECTOR_KEY_RE.exec(key);
  if (!match) return null;
  const i = Number(match[1]);
  const j = Number(match[2]);
  if (!Number.isSafeInteger(i) || !Number.isSafeInteger(j)) return null;
  return { i, j };
}

/** A player-placed waypoint on a ring position or notable feature. */
export interface Waypoint {
  id: number;
  pos: RingPos;
  label: string;
  feature?: FeatureRef;
}

/** A single recorded notable-feature discovery in a ring's atlas. */
export interface AtlasEntry {
  ref: FeatureRef;
  kind: FeatureKind;
  nameSeed: number;
  pos: RingPos;
  /** Wall-clock time (ms since epoch) when the entry was recorded. */
  atMs: number;
  how: 'arrived' | 'surveyed';
}

/** Complete persisted and synced atlas state for one ring. */
export interface AtlasSnapshot {
  ringKey: RingKey;
  entries: AtlasEntry[];
  waypoints: Waypoint[];
  sectorsVisited: number;
  /**
   * Canonical `"i/j"` keys (formatted by `sectorKey`) for every sector the player has visited.
   * Optional so legacy `ATLAS_VERSION = 1` snapshots written without this field remain valid.
   */
  visitedSectors?: string[];
}

/** Format version stored alongside every saved atlas. */
export const ATLAS_VERSION = 1;

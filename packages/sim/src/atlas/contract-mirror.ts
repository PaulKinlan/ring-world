// Temporary isolated mirror of `contract-explore` (PR #466 / #456) and the
// `worldgen-notable-features` (#458) query contract so `#471` (`sim-atlas`) can stage
// strictly inside its owned files without touching `packages/core` or `packages/worldgen`.
// TODO(#456): delete mirrored explore types and import directly from `@arcward/core`.
// TODO(#458): wire default `FeatureSource` to `featuresNear` from `@arcward/worldgen`.
import type { RingKey, RingPos, RingSpec, SurveyResult } from '@arcward/core';

/** Landform and viewpoint kinds reported as notable features (design 20). */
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
  id: number;
  kind: FeatureKind;
  pos: RingPos;
  score: number;
  sizeM: number;
  nameSeed: number;
}

/** All notable features ranked for a single address sector. */
export interface SectorFeatures {
  ringKey: RingKey;
  i: number;
  j: number;
  features: Feature[];
}

/** Stable reference to a feature within its ring (`i`, `j` sector indices and sector-local `id`). */
export type FeatureRef = {
  i: number;
  j: number;
  id: number;
};

const FEATURE_REF_KEY_RE = /^(0|-?[1-9]\d*)\/(0|-?[1-9]\d*)\/(0|-?[1-9]\d*)$/;

/** Canonical text form of a `FeatureRef` (`i/j/id`). Matches `PR #466` verbatim. */
export function featureRefKey(ref: FeatureRef): string {
  const { i, j, id } = ref;
  if (!Number.isSafeInteger(i) || !Number.isSafeInteger(j) || !Number.isSafeInteger(id)) {
    throw new RangeError(`FeatureRef fields must be safe integers, got (${i}, ${j}, ${id})`);
  }
  return `${i + 0}/${j + 0}/${id + 0}`;
}

/** Inverse of `featureRefKey`. Returns `null` for malformed or non-canonical keys. */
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
}

/** Format version stored alongside every saved atlas. */
export const ATLAS_VERSION = 1;

/** Feature summary attached to `SurveyResult.feature` when the survey ray snaps to one. */
export interface SurveyFeature {
  ref: FeatureRef;
  kind: FeatureKind;
  nameSeed: number;
  /** True when the feature was already recorded in the atlas before this survey (false -> "new"). */
  discovered: boolean;
}

/** `SurveyResult` extended with the optional `feature` field from `contract-explore`. */
export type SurveyResultWithFeature = SurveyResult & { feature?: SurveyFeature };

/** Main -> sim atlas message variants from `contract-explore` (`PR #466`). */
export type ExploreMainToSim =
  | { v: 1; type: 'loadAtlas'; snapshot: AtlasSnapshot | null }
  | { v: 1; type: 'setWaypoint'; pos: RingPos; label: string; feature?: FeatureRef }
  | { v: 1; type: 'clearWaypoint'; id: number };

/** Sim -> main atlas message variants from `contract-explore` (`PR #466`). */
export type ExploreSimToMain =
  | { v: 1; type: 'discovery'; entry: AtlasEntry }
  | { v: 1; type: 'atlas'; snapshot: AtlasSnapshot };

/** Minimal query boundary matching `worldgen-notable-features`'s `featuresNear`. */
export interface FeatureSource {
  featuresNear(spec: RingSpec, pos: RingPos, radiusM: number): readonly Feature[];
}

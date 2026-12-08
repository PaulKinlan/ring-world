// Temporary local mirror of the additive `contract-explore` types (docs/tasks/contract-explore.md).
// TODO(#456): Delete this file and import `ATLAS_VERSION`, `AtlasEntry`, `AtlasSnapshot`,
// `FEATURE_KIND_IDS`, `FeatureKind`, `FeatureRef`, and `Waypoint` (plus `MainToSim` / `SimToMain`
// `loadAtlas` and `atlas` variants) directly from `@arcward/core` once #456 merges.
import type { RingKey, RingPos } from '@arcward/core';

export const ATLAS_VERSION = 1 as const;

export type FeatureKind = 'peak' | 'ridge' | 'canyon' | 'basin' | 'vista' | 'shore' | 'waterfall';

export const FEATURE_KIND_IDS = {
  peak: 0,
  ridge: 1,
  canyon: 2,
  basin: 3,
  vista: 4,
  shore: 5,
  waterfall: 6,
} as const satisfies Record<FeatureKind, number>;

export interface FeatureRef {
  i: number;
  j: number;
  id: number;
}

export interface Waypoint {
  id: number;
  pos: RingPos;
  label: string;
  feature?: FeatureRef;
}

export interface AtlasEntry {
  ref: FeatureRef;
  kind: FeatureKind;
  nameSeed: number;
  pos: RingPos;
  atMs: number;
  how: 'arrived' | 'surveyed';
}

export interface AtlasSnapshot {
  ringKey: RingKey;
  entries: AtlasEntry[];
  waypoints: Waypoint[];
  sectorsVisited: number;
}

export interface AtlasSimMessage {
  v: 1;
  type: 'atlas';
  snapshot: AtlasSnapshot;
}

export interface LoadAtlasMainMessage {
  v: 1;
  type: 'loadAtlas';
  snapshot: AtlasSnapshot | null;
}

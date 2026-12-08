// Temporary local mirror of explore-loop contracts (`docs/tasks/contract-explore.md`, PR #466).
// Swap these types/constants to imports from `@arcward/core` once `#456` merges to `main`.
import type { RingKey, RingPos } from '@arcward/core';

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

export interface Feature {
  id: number;
  kind: FeatureKind;
  pos: RingPos;
  score: number;
  sizeM: number;
  nameSeed: number;
}

export interface SectorFeatures {
  ringKey: RingKey;
  i: number;
  j: number;
  features: Feature[];
}

export interface GenSectorFeaturesJob {
  readonly kind: 'genSectorFeatures';
  readonly ringKey: RingKey;
  readonly i: number;
  readonly j: number;
}

export interface SectorFeaturesResult {
  readonly kind: 'sectorFeatures';
  readonly data: SectorFeatures;
}

export const EXPLORE_BUDGETS = {
  sectorFeaturesMs: 30,
  featureLookupUs: 20,
} as const;

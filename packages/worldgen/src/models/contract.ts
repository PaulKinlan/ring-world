// TEMPORARY local mirror of the `contract-models` types this task consumes (#1095, PR #1089),
// as AGENTS.md "Stage downstream tasks in parallel with local mirrors" allows. Matches
// `packages/core/src/models.ts` and `BUDGETS.modelSitesMs` on that branch exactly. When the
// contract merges, delete this file and import these names from `@arcward/core` instead.
import type { RingPos, TileKey } from '@arcward/core';

export type ModelKind = 'prop' | 'ruin' | 'station' | 'craft';

/** One placed model, as worldgen returns it. The renderer picks a model of this kind by seed. */
export interface ModelSite {
  modelKind: ModelKind;
  pos: RingPos;
  yawRad: number;
  scale: number;
  /** Unsigned 32-bit integer; the same place always gives the same seed. */
  seed: number;
}

export interface ModelSites {
  key: TileKey;
  sites: ModelSite[];
}

/** `BUDGETS.modelSitesMs`: model placement for one tile in a worker. */
export const MODEL_SITES_BUDGET_MS = 1;

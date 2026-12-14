// Public types for generated ring survival profiles and per-sector danger ratings
// (docs/tasks/worldgen-survival-profile.md, docs/design/75-survival-mode.md).

/** Discrete sector danger tier from calm (0) to deadly (3), shown by the survey at a distance. */
export type DangerRating = 0 | 1 | 2 | 3;

/** Dominant environmental or structural hazard driving a sector's danger rating. */
export type DangerCause = 'dry' | 'cold' | 'thin-air' | 'breach' | 'dark' | 'none';

/** Ring-wide Expedition survival multipliers and environment parameters derived from RingSpec. */
export interface SurvivalProfile {
  readonly waterRate: number;
  readonly foodRate: number;
  readonly coldNightDropC: number;
  readonly heatBiasC: number;
  readonly airlessSectorShare: number;
  readonly salvageRichness: number;
  readonly lifeRichness: number;
}

/** Allocation-free output record populated by `sectorDangerAt`. */
export interface SectorDanger {
  rating: DangerRating;
  cause: DangerCause;
}

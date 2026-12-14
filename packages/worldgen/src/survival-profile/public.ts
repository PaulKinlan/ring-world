// Public API for per-ring survival profiles and per-sector danger ratings (design 75 section 5).
export { createSectorDanger, sectorDangerAt, survivalProfileOf } from './profile.ts';
export type { DangerCause, DangerRating, SectorDanger, SurvivalProfile } from './types.ts';

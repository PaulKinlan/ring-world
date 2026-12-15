// Water in worldgen: the river network, carving, hydrology profiles, and the water service (design 35).

export { emptyWaterInfo, type WaterInfo } from './carve/index.ts';
export {
  type GeneratorHydrologyProfile,
  type HydrologyRegime,
  hasCuratedHydrologyProfile,
  isWaterPhaseInOptionBWindow,
  isWaterPosInOneillOptionBWindow,
  listGeneratorHydrologyProfiles,
  resolveGeneratorHydrologyProfile,
  resolveHydrologyProfileForSpec,
  resolveWaterOptionBBandPairs,
  WATER_ONEILL_SEAM_MARGIN_PHASE,
} from './profiles.ts';
export { createWater } from './water-at.ts';

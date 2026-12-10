// Public exports for packages/worldgen/src/water (#1495, #2049).
export {
  createWater,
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
} from './index.ts';

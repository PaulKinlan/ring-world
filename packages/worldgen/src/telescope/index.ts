// The arch telescope's patch (idea G4, design 54, task `worldgen-telescope-patch`).
export { telescopeIndexAt, telescopePatchLayout, telescopeTexelPos } from './layout.ts';
export { clearTelescopeCache, telescopePatch } from './patch.ts';
export {
  TELESCOPE_COVER,
  TELESCOPE_FINE_MAX_LEVEL,
  TELESCOPE_FLAG,
  TELESCOPE_PATCH_SIZE,
  type TelescopeCoverName,
  type TelescopeLayout,
  type TelescopePatch,
  type TelescopePatchJob,
  type TelescopePatchResult,
  type TelescopePlace,
} from './types.ts';

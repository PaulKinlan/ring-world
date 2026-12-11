// Narrow re-export shim for headless/Node fallback acoustic probing so
// `audio/world-probe-fallback.ts` never defeats `@arcward/worldgen` tree-shaking via
// bare `import('@arcward/worldgen')` (#4765).
export {
  caveEntrancesNear,
  climateInto,
  createClimateSample,
  createWater,
  featuresNear,
  heightAt,
  materialAt,
  modelSitesFor,
  plantCover,
  ringContext,
  stationsNear,
} from '@arcward/worldgen';

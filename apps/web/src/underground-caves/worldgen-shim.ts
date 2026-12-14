// Narrow re-export shim for natural cave probing so `underground-caves/boot.ts` never
// defeats `@arcward/worldgen` tree-shaking via bare `import('@arcward/worldgen')` (#4765).
export {
  applyCavesToDensity,
  baseFoundationHeightAt,
  caveSampleInto,
  createCaveSample,
  heightAt,
  ringContext,
} from '@arcward/worldgen';
export { sharedMainRingContext } from '../shared-ring-context.ts';

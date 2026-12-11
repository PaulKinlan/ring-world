// Narrow re-export shim for synchronous `modelSitesFor` fallback so `models/boot.ts` never
// defeats `@arcward/worldgen` tree-shaking via bare `import('@arcward/worldgen')` (#4765).
export { modelSitesFor } from '@arcward/worldgen';

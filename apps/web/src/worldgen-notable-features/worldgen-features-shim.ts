// Narrow re-export shim for notable feature queries so `worldgen-notable-features/boot.ts` never
// defeats `@arcward/worldgen` tree-shaking via bare `import('@arcward/worldgen')` (#4765).
export { featuresNear, ringContext } from '@arcward/worldgen';

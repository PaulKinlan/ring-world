// Narrow re-export shim for ground sampler lookup so `instant-class-switch/swap.ts` never
// defeats `@arcward/worldgen` tree-shaking via bare `import('@arcward/worldgen')` (#4765).
export { groundFor } from '@arcward/worldgen';
export { sharedMainRingContext } from '../shared-ring-context.ts';

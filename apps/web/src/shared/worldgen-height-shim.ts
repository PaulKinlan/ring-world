// Narrow re-export shim for terrain height sampling so lazy dynamic imports never
// defeat `@arcward/worldgen` tree-shaking via bare `import('@arcward/worldgen')` (#4765).
export { heightAt, ringContext } from '@arcward/worldgen';

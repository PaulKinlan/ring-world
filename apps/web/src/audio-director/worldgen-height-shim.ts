// Narrow re-export shim for audio-director terrain height sampling so Vite/Rolldown does not
// defeat `@arcward/worldgen` tree-shaking via dynamic namespace `import('@arcward/worldgen')` (#4765).
export { heightAt, ringContext } from '@arcward/worldgen';

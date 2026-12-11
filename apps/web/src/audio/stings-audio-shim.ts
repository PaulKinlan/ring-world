// Narrow static re-export shim so `stings-boot.ts` does not defeat `@arcward/audio`
// tree-shaking via dynamic namespace `import('@arcward/audio')` (#4765).
export { createStingPlayer, formatStingCaption } from '@arcward/audio';

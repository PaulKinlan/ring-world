// Narrow static re-export shim so `underground-caves/boot.ts` does not defeat `@arcward/audio`
// tree-shaking via dynamic namespace `import('@arcward/audio')` (#4765).
export { DEFAULT_AIR_THICKNESS_M, startSoundscapeAudio } from '@arcward/audio';

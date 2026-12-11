// Narrow static re-export shim so `soundscape-boot.ts` does not defeat `@arcward/audio`
// tree-shaking via dynamic namespace `import('@arcward/audio')` (#4765).
export {
  advanceFootstepCadence,
  computeCraftAirspeedFactor,
  computeHighAltitudeFactor,
  computeRimWallPan,
  computeRimWallProximity,
  createFootstepCadence,
  createSoundscapeCueTracker,
  DEFAULT_AIR_THICKNESS_M,
  emptySoundscapeParams,
  evaluateSoundscapeCues,
  mergeSoundscapeParams,
  startFootstepAudio,
  startSoundscapeAudio,
} from '@arcward/audio';

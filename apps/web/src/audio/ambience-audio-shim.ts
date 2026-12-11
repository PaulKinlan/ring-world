// Narrow static re-export shim so `ambience-boot.ts` does not defeat `@arcward/audio`
// tree-shaking via dynamic namespace `import('@arcward/audio')` (#4765).
export {
  airDensityScale,
  DEFAULT_AIR_THICKNESS_M,
  startAmbienceAudio,
  windStrength,
} from '@arcward/audio';

// Public exports for packages/audio/src/stings (#1495, #2049).
export {
  type CreateStingPlayerOptions,
  createStingPlayer,
  type StingPlayer,
} from './player.ts';
export {
  emptyStingParams,
  formatStingCaption,
  isStingKind,
  type RingHarmonicPalette,
  ringPaletteFromSeed,
  STING_DURATIONS_S,
  STING_KINDS,
  type StingCaptionEvent,
  type StingCategory,
  type StingKind,
  type StingParams,
  type StingTriggerOptions,
  sanitizeStingParams,
  stingCategory,
} from './types.ts';
export { renderStingToBuffers, StingVoice } from './voice.ts';

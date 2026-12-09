// Public exports for packages/audio/src/music (Choice A1(b) Generative Ring-Seeded Ambient Music).
export {
  type AmbientMusicController,
  type AmbientMusicStats,
  type CreateAmbientMusicOptions,
  createAmbientMusicController,
} from './start.ts';
export {
  type AmbientMusicParams,
  emptyAmbientMusicParams,
  formatMusicCaption,
  isMusicBloomKind,
  MUSIC_BLOOM_KINDS,
  MUSIC_MODES,
  MUSIC_PROCESSOR_NAME,
  type MusicBloomKind,
  type MusicBloomOptions,
  type MusicCaptionEvent,
  type MusicModeName,
  type MusicWorkletMessage,
  musicProfileFromRing,
  type RingMusicProfile,
  type RingMusicSeedInput,
  sanitizeAmbientMusicParams,
  sanitizeMusicProfile,
} from './types.ts';
export { AmbientMusicVoice, renderMusicBloomToBuffers } from './voice.ts';

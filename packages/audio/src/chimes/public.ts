// Public exports for packages/audio/src/chimes (#1495, #2049).
export {
  CHIME_MATERIALS,
  CHIME_MIN_WIND_STRENGTH,
  CHIME_SCALES,
  CHIME_TUBE_COUNT,
  type ChimeMaterial,
  type ChimeMaterialProfile,
  type ChimeParams,
  type ChimeScale,
  type ChimeTargets,
  computeChimeTargets,
  DEFAULT_CHIME_PARAMS,
  emptyChimeParams,
  emptyChimeTargets,
  fillScaleFrequenciesHz,
  mergeChimeParams,
  resolveChimeMaterialId,
  resolveChimeScaleId,
  sanitizeChimeParams,
  sanitizeChimeSeed,
  scaleFrequenciesHz,
} from './params.ts';
export {
  CHIME_SNAPSHOT_BYTES,
  type ChimeViews,
  chimeViews,
  createChimeBuffer,
  readChimeParams,
  readChimeSeq,
  writeChimeParams,
} from './shared.ts';
export {
  type ChimeAudioHandle,
  type ChimeAudioStats,
  type StartChimeOptions,
  startChimeAudio,
} from './start.ts';
export { ChimeVoice } from './voice.ts';

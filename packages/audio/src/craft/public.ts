// Public exports for packages/audio/src/craft (#1495, #2049).
export {
  type CraftAudioController,
  type CreateCraftAudioControllerOptions,
  createCraftAudioController,
  DEFAULT_CRAFT_VOLUME,
} from './player.ts';
export {
  CRAFT_AUDIO_FLAG,
  CRAFT_FLYCYCLE_BOOST_MPS,
  CRAFT_GROUND_WASH_MAX_ALT_M,
  CRAFT_PEAK_CEILING,
  CRAFT_SHIP_BOOST_MPS,
  CRAFT_SLIPSTREAM_MIN_SPEED_MPS,
  CRAFT_SUIT_DASH_MPS,
  type CraftAudioFrame,
  type CraftAudioParams,
  computeCraftSlipstreamFactor,
  craftAudioParamsFromTelemetry,
  DEFAULT_CRAFT_AUDIO_PARAMS,
  emptyCraftAudioFrame,
  emptyCraftAudioParams,
  isCraftAudioActive,
  mergeCraftAudioParams,
  sanitizeCraftAudioParams,
} from './types.ts';
export { CraftAudioVoice } from './voice.ts';

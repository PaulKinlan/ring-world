// @arcward/audio: AudioWorklet sound. M1: a wind skeleton.
// Public entry point. Other packages may import only from here.
export {
  type AmbienceParams,
  type AmbienceTargets,
  AUDIO_AMBIENCE_FLAG,
  airDensityScale,
  computeAmbienceTargets,
  DEFAULT_AIR_THICKNESS_M,
  DEFAULT_AMBIENCE_PARAMS,
  emptyAmbienceParams,
  emptyAmbienceTargets,
  ringSeedToAudioSeed,
  sanitizeAmbienceParams,
} from './ambience/params.ts';
export {
  AMBIENCE_SNAPSHOT_BYTES,
  type AmbienceViews,
  ambienceViews,
  createAmbienceBuffer,
  readAmbienceParams,
  writeAmbienceParams,
} from './ambience/shared.ts';
export {
  type AmbienceAudioHandle,
  type AmbienceAudioStats,
  type StartAmbienceOptions,
  startAmbienceAudio,
} from './ambience/start.ts';
export {
  AMBIENCE_SMOOTH_S,
  AmbienceVoice,
} from './ambience/voice.ts';
export {
  type BuildingAudioHandle,
  type BuildingAudioStats,
  type StartBuildingAudioOptions,
  startBuildingAudio,
} from './building/start.ts';
export {
  AUDIO_BUILDING_FLAG,
  BUDGET_BUILDING_AUDIO_BLOCK_MS,
  BUILDING_PART_AUDIO_KINDS,
  type BuildingAudioCueEvent,
  type BuildingAudioParams,
  type BuildingAudioTriggerAction,
  type BuildingPartAudioKind,
  emptyBuildingAudioParams,
  formatBuildingCue,
  mergeBuildingAudioParams,
  sanitizeBuildingAudioParams,
} from './building/types.ts';
export { BuildingVoice } from './building/voice.ts';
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
} from './chimes/params.ts';
export {
  CHIME_SNAPSHOT_BYTES,
  type ChimeViews,
  chimeViews,
  createChimeBuffer,
  readChimeParams,
  readChimeSeq,
  writeChimeParams,
} from './chimes/shared.ts';
export {
  type ChimeAudioHandle,
  type ChimeAudioStats,
  type StartChimeOptions,
  startChimeAudio,
} from './chimes/start.ts';
export { ChimeVoice } from './chimes/voice.ts';
export {
  type CraftAudioController,
  type CreateCraftAudioControllerOptions,
  createCraftAudioController,
} from './craft/player.ts';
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
} from './craft/types.ts';
export { CraftAudioVoice } from './craft/voice.ts';
export {
  type CreateEchoStonePlayerOptions,
  createEchoStonePlayer,
  type EchoStonePlayer,
  type EchoStoneTriggerRequest,
} from './echo-stones/player.ts';
export {
  DEFAULT_ECHO_STONE_PARAMS,
  ECHO_AUDIBLE_RANGE_M,
  ECHO_CADENCES,
  ECHO_DUCK_ATTACK_S,
  ECHO_DUCK_GAIN,
  ECHO_DUCK_RELEASE_S,
  ECHO_HUM_MAX_LINEAR,
  ECHO_PATINA_AGED_HZ,
  ECHO_PATINA_BRIGHT_HZ,
  ECHO_PLAYBACK_DURATION_S,
  ECHO_PROXIMITY_HUM_RANGE_M,
  ECHO_STONES_FLAG,
  ECHO_STOP_FADE_S,
  ECHO_TIMBRES,
  type EchoCadence,
  type EchoStonePlaybackParams,
  type EchoStoneRenderFrame,
  type EchoTimbre,
  echoDistanceAttenuation,
  emptyEchoStoneParams,
  emptyEchoStoneRenderFrame,
  isEchoCadence,
  isEchoTimbre,
  mergeEchoStoneParams,
  patinaCutoffHz,
  resolveEchoCadenceId,
  resolveEchoTimbreId,
  sanitizeEchoSeed,
  sanitizeEchoStoneParams,
} from './echo-stones/types.ts';
export { EchoStoneVoice } from './echo-stones/voice.ts';
export {
  type ActivityCycleMirror,
  AUDIO_FAUNA_CUE_EVENT,
  type CreateFaunaAudioControllerOptions,
  computeFaunaActivityWeights,
  createFaunaAudioController,
  createFaunaCueTracker,
  DEFAULT_FAUNA_AUDIO_PARAMS,
  emptyFaunaActivityWeights,
  emptyFaunaAudioParams,
  evaluateFaunaCues,
  FAUNA_AUDIO_FLAG,
  FAUNA_CUE_COOLDOWN_MS,
  FAUNA_PROCESSOR,
  type FaunaActivityWeights,
  type FaunaAudioController,
  type FaunaAudioFrame,
  type FaunaAudioParams,
  type FaunaAudioStats,
  type FaunaBodyPlanMirror,
  type FaunaCallKind,
  type FaunaCueEvent,
  type FaunaCueKind,
  type FaunaCueTracker,
  FaunaVoice,
  type FaunaWorldAudioInput,
  faunaParamsFromWorldState,
  isFaunaAudioActive,
  mergeFaunaAudioParams,
  sanitizeFaunaAudioParams,
} from './fauna/index.ts';
export {
  type FootstepAudioHandle,
  type FootstepAudioStats,
  type StartFootstepOptions,
  startFootstepAudio,
} from './footsteps/start.ts';
export {
  advanceFootstepCadence,
  createFootstepCadence,
  DEFAULT_FOOTSTEP_PARAMS,
  emptyFootstepParams,
  FOOTSTEP_LAND_SPEED_MPS,
  FOOTSTEP_MATERIALS,
  FOOTSTEP_MIN_SPEED_MPS,
  FOOTSTEP_STRIDE_PAN,
  type FootstepCadenceInput,
  type FootstepCadenceState,
  type FootstepKind,
  type FootstepMaterial,
  type FootstepParams,
  type FootstepTrigger,
  isFootstepMaterial,
  mergeFootstepParams,
  resolveFootstepMaterialId,
  sanitizeFootstepParams,
} from './footsteps/types.ts';
export { FootstepVoice } from './footsteps/voice.ts';
export {
  createSoundscapeCueTracker,
  cueDirectionFromPan,
  evaluateSoundscapeCues,
  SOUNDSCAPE_CUE_COOLDOWN_MS,
  type SoundscapeCueDirection,
  type SoundscapeCueEvent,
  type SoundscapeCueKind,
  type SoundscapeCueTracker,
} from './soundscape/cues.ts';
export {
  AUDIO_SOUNDSCAPE_FLAG,
  computeCraftAirspeedFactor,
  computeHighAltitudeFactor,
  computeRimWallPan,
  computeRimWallProximity,
  computeSoundscapeTargets,
  DEFAULT_SOUNDSCAPE_PARAMS,
  emptySoundscapeParams,
  emptySoundscapeTargets,
  MAX_RIM_ZONE_M,
  mergeSoundscapeParams,
  type SoundscapeParams,
  type SoundscapeTargets,
  sanitizeSoundscapeParams,
} from './soundscape/params.ts';
export {
  CAVE_REVERB_MAX_BYTES,
  CAVE_REVERB_MAX_DELAY_S,
  CaveReverb,
} from './soundscape/reverb.ts';
export {
  createSoundscapeBuffer,
  readSoundscapeParams,
  readSoundscapeSeq,
  SOUNDSCAPE_SNAPSHOT_BYTES,
  type SoundscapeViews,
  soundscapeViews,
  writeSoundscapeParams,
} from './soundscape/shared.ts';
export {
  type SoundscapeAudioHandle,
  type SoundscapeAudioStats,
  type StartSoundscapeOptions,
  startSoundscapeAudio,
} from './soundscape/start.ts';
export { SoundscapeVoice } from './soundscape/voice.ts';
export {
  AUDIO_FLAG,
  type AudioHandle,
  type AudioStats,
  type StartAudioOptions,
  startAudio,
  UNDERRUN_POLL_MS,
} from './start.ts';
export {
  type CreateStingPlayerOptions,
  createStingPlayer,
  type StingPlayer,
} from './stings/player.ts';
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
} from './stings/types.ts';
export { renderStingToBuffers, StingVoice } from './stings/voice.ts';
export {
  type StartWeatherOptions,
  startWeatherAudio,
  type WeatherAudioHandle,
  type WeatherAudioStats,
} from './weather/start.ts';
export {
  computeThunderPropagation,
  DEFAULT_WEATHER_PARAMS,
  emptyWeatherParams,
  formatThunderCaption,
  MAX_THUNDER_DISTANCE_M,
  mergeWeatherParams,
  SPEED_OF_SOUND_MPS,
  sanitizeWeatherParams,
  type ThunderArrivalEvent,
  type ThunderPropagation,
  type WeatherParams,
} from './weather/types.ts';
export { WeatherVoice } from './weather/voice.ts';
export {
  FIXED_STRENGTH,
  windCutoffHz,
  windGain,
  windStrength,
} from './wind-params.ts';

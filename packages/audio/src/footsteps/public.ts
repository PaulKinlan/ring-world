// Public exports for packages/audio/src/footsteps (#1495, #2049).
export {
  DEFAULT_FOOTSTEP_VOLUME,
  type FootstepAudioHandle,
  type FootstepAudioStats,
  type StartFootstepOptions,
  startFootstepAudio,
} from './start.ts';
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
} from './types.ts';
export { FootstepVoice } from './voice.ts';

// Public exports for packages/audio/src/unified-worklet (Unified Multi-Voice AudioWorklet Mixer
// & Lock-Free SAB Parameter + SPSC Trigger Ring-Buffer).
export {
  canUseUnifiedSharedBuffer,
  createUnifiedSharedBuffer,
  drainUnifiedTriggers,
  pushUnifiedTrigger,
  readUnifiedDroppedTriggers,
  readUnifiedParamsInto,
  readUnifiedSeqlockSeq,
  UNIFIED_RING_DROPPED_INDEX,
  UNIFIED_RING_READ_INDEX,
  UNIFIED_RING_WRITE_INDEX,
  UNIFIED_SEQ_INDEX,
  UNIFIED_SHARED_BYTES,
  UNIFIED_TRIGGER_RING_CAPACITY,
  type UnifiedSeqlockReadResult,
  type UnifiedSharedViews,
  unifiedSharedViews,
  writeUnifiedParams,
} from './shared.ts';
export {
  type StartUnifiedAudioWorkletOptions,
  startUnifiedAudioWorklet,
  type UnifiedAudioWorkletHandle,
} from './start.ts';
export {
  createScratchVoiceTrigger,
  cueVoiceCodeToKind,
  cueVoiceKindToCode,
  emptyUnifiedMixerParams,
  isUnifiedCueVoiceKind,
  isUnifiedQualityTier,
  sanitizeUnifiedMixerParams,
  sanitizeUnifiedVoiceTriggerInto,
  UNIFIED_CUE_VOICE_KINDS,
  UNIFIED_VOICE_BUDGETS,
  UNIFIED_WORKLET_PROCESSOR_NAME,
  type UnifiedCueVoiceKind,
  type UnifiedMixerParams,
  type UnifiedQualityTier,
  type UnifiedVoiceTrigger,
  type UnifiedWorkletMessage,
  type UnifiedWorkletStats,
} from './types.ts';
export { UnifiedMixerDSP, type UnifiedMixerOptions } from './voice.ts';

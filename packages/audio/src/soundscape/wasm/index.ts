// Consolidated fdn-SIMD bridge for `packages/audio/src/soundscape/reverb.ts` (`CaveReverb`).
import {
  createFdnSimdInstance,
  FDN_F32_CEIL,
  FDN_F32_DAMP,
  FDN_F32_DRY_SCALE,
  FDN_F32_FB4,
  FDN_F32_IN_LW4,
  FDN_F32_IN_RW4,
  FDN_F32_KNEE,
  FDN_F32_METALLIC,
  FDN_F32_STEP_OUTL,
  FDN_F32_STEP_OUTR,
  FDN_F32_WET,
  FDN_F32_WET_ALPHA,
  FDN_F32_WET_TGT,
  FDN_I32_HAS_RIGHT,
  FDN_I32_MODE,
  FDN_I32_MONO,
  FDN_I32_TAIL_ACTIVE,
  FDN_SIMD_MAX_FRAMES,
  FDN_SIMD_MAX_POOL_FLOATS,
  type FdnSimdInstance,
  fdnSimdLoader,
} from '../../dsp-wasm/fdn-simd/index.ts';

export const REVERB_WASM_MAX_BYTES = 4096;
export const REVERB_WASM_MAX_POOL_FLOATS = FDN_SIMD_MAX_POOL_FLOATS;
export const REVERB_WASM_CHUNK_FRAMES = FDN_SIMD_MAX_FRAMES;

export {
  FDN_F32_CEIL,
  FDN_F32_DAMP,
  FDN_F32_DRY_SCALE,
  FDN_F32_FB4,
  FDN_F32_IN_LW4,
  FDN_F32_IN_RW4,
  FDN_F32_KNEE,
  FDN_F32_METALLIC,
  FDN_F32_STEP_OUTL,
  FDN_F32_STEP_OUTR,
  FDN_F32_WET,
  FDN_F32_WET_ALPHA,
  FDN_F32_WET_TGT,
  FDN_I32_HAS_RIGHT,
  FDN_I32_MODE,
  FDN_I32_MONO,
  FDN_I32_TAIL_ACTIVE,
  FDN_SIMD_MAX_FRAMES,
  type FdnSimdInstance,
  fdnSimdLoader,
};

import { soundscapeKernelLoader } from './runtime.ts';

export {
  applyDryLimiterOut,
  copyBlockFromSoundscapeWasm,
  copyBlockToSoundscapeWasm,
  createSoundscapeVoiceWasm,
  resetWasmSvfState,
  SOUNDSCAPE_WASM_MAX_FRAMES,
  type SoundscapeWasmInstance,
  SS_F32_CH_DECAY,
  SS_F32_CH_END,
  SS_F32_CH_ENV,
  SS_F32_CH_FREQ,
  SS_F32_CH_GAIN_L,
  SS_F32_CH_GAIN_R,
  SS_F32_CH_MOD_PHASE,
  SS_F32_CH_MOD_RATIO,
  SS_F32_CH_PHASE,
  SS_F32_DR_DECAY,
  SS_F32_DR_END,
  SS_F32_DR_ENV,
  SS_F32_DR_FREQ,
  SS_F32_DR_GAIN_L,
  SS_F32_DR_GAIN_R,
  SS_F32_DR_PHASE,
  SS_F32_FOL4,
  SS_F32_GAIN0,
  SS_F32_GAIN1,
  SS_F32_GAIN2,
  SS_F32_GAIN3,
  SS_F32_K,
  SS_F32_LFO4,
  SS_F32_LP_L,
  SS_F32_LP_R,
  SS_F32_TGT0,
  SS_F32_TGT1,
  SS_F32_TGT2,
  SS_F32_TGT3,
  SS_F32_TWO_PI_OVER_SR,
  SS_FLAG_CHORUS,
  SS_FLAG_CRAFT,
  SS_FLAG_DRIP,
  SS_FLAG_FOLIAGE,
  SS_FLAG_HAS_RIGHT,
  SS_FLAG_HISS,
  SS_FLAG_MONO,
  SS_FLAG_REVERB,
  SS_FLAG_RIM,
  SS_FLAG_WF,
  SS_I32_ACTIVE_CHORUS,
  SS_I32_ACTIVE_DRIPS,
  SS_I32_CH_ACTIVE,
  SS_I32_CH_AGE,
  SS_I32_CH_ATK_LEN,
  SS_I32_DR_ACTIVE,
  SS_I32_FLAGS,
  setWasmSvfCoeff,
  soundscapeKernelLoader,
  syncSoundscapeWasmSvf,
  syncWasmSvfStereo,
  writeSoundscapeBlockParams,
} from './runtime.ts';

let disabledForTest = false;
let voiceDisabledForTest = false;

/** Instantiates a shared Fixed-Width v128 SIMD FDN instance for `CaveReverb`. */
export function createCaveReverbFdnInstance(
  delays: readonly [number, number, number, number],
): FdnSimdInstance {
  return createFdnSimdInstance(delays, disabledForTest);
}

/** Toggles WASM execution in tests so pure-TS fallback and parity suites remain covered. */
export function setCaveReverbWasmDisabledForTest(disabled: boolean): void {
  disabledForTest = disabled;
}

/** Returns whether WASM execution is disabled via test toggle. */
export function isCaveReverbWasmDisabledForTest(): boolean {
  return disabledForTest;
}

/** Returns true when synchronous WAT/WASM CaveReverb acceleration is available and enabled. */
export function isCaveReverbWasmActive(): boolean {
  if (disabledForTest) return false;
  return fdnSimdLoader.getModule() !== null;
}

/** Returns the compiled shared fdn-SIMD WASM byte length when loaded, or `0`. */
export function getCaveReverbWasmByteLength(): number {
  if (!isCaveReverbWasmActive()) return 0;
  return fdnSimdLoader.getBytes().byteLength;
}

/** Toggles `SoundscapeVoice` dry-DSP SIMD WASM execution for TS parity tests & benches. */
export function setSoundscapeVoiceWasmDisabledForTest(disabled: boolean): void {
  voiceDisabledForTest = disabled;
}

/** Returns whether `SoundscapeVoice` dry-DSP SIMD WASM execution is disabled via test toggle. */
export function isSoundscapeVoiceWasmDisabledForTest(): boolean {
  return voiceDisabledForTest;
}

/** Returns true when synchronous `soundscape-kernel.wasm` is compiled and enabled. */
export function isSoundscapeVoiceWasmActive(): boolean {
  if (voiceDisabledForTest) return false;
  return soundscapeKernelLoader.getModule() !== null;
}

/** Returns compiled `soundscape-kernel.wasm` byte length when active, or `0`. */
export function getSoundscapeVoiceWasmByteLength(): number {
  if (!isSoundscapeVoiceWasmActive()) return 0;
  return soundscapeKernelLoader.getBytes().byteLength;
}

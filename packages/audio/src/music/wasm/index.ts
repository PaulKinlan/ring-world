// Consolidated modal-SIMD bridge for `packages/audio/src/music` (`AmbientMusicVoice`).
import {
  createModalSimdInstance,
  MODAL_ARR_ACTIVE,
  MODAL_ARR_ATTACK,
  MODAL_ARR_DECAY_MUL,
  MODAL_ARR_DELAY,
  MODAL_ARR_ELAPSED,
  MODAL_ARR_ENV,
  MODAL_ARR_OVERTONE_AMP,
  MODAL_ARR_OVERTONE_RATIO,
  MODAL_ARR_PAN_L,
  MODAL_ARR_PAN_R,
  MODAL_ARR_PHASE,
  MODAL_ARR_PHASE_INC,
  MODAL_ARR_SHIMMER_DEPTH,
  MODAL_ARR_SWEEP_MUL,
  MODAL_ARR_TARGET_AMP,
  MODAL_F32_CEIL,
  MODAL_F32_KNEE,
  MODAL_F32_MASTER_ALPHA,
  MODAL_F32_MASTER_ENV,
  MODAL_F32_MASTER_TGT,
  MODAL_F32_POST_LP_ALPHA,
  MODAL_F32_POST_LP_L,
  MODAL_F32_POST_LP_R,
  MODAL_I32_LIM_MODE,
  MODAL_I32_MONO,
  MODAL_I32_QUAD_COUNT,
  MODAL_I32_SVF_ENABLE,
  type ModalSimdInstance,
  modalSimdLoader,
} from '../../dsp-wasm/modal-simd/index.ts';

export const MUSIC_WASM_MAX_BYTES = 4096;
export const MUSIC_WASM_CHUNK_FRAMES = 4096;
export const MUSIC_PAD_VOICES = 6;
export const MUSIC_MOTIF_SLOTS = 8;

export {
  MODAL_ARR_ACTIVE,
  MODAL_ARR_ATTACK,
  MODAL_ARR_DECAY_MUL,
  MODAL_ARR_DELAY,
  MODAL_ARR_ELAPSED,
  MODAL_ARR_ENV,
  MODAL_ARR_OVERTONE_AMP,
  MODAL_ARR_OVERTONE_RATIO,
  MODAL_ARR_PAN_L,
  MODAL_ARR_PAN_R,
  MODAL_ARR_PHASE,
  MODAL_ARR_PHASE_INC,
  MODAL_ARR_SHIMMER_DEPTH,
  MODAL_ARR_SWEEP_MUL,
  MODAL_ARR_TARGET_AMP,
  MODAL_F32_CEIL,
  MODAL_F32_KNEE,
  MODAL_F32_MASTER_ALPHA,
  MODAL_F32_MASTER_ENV,
  MODAL_F32_MASTER_TGT,
  MODAL_F32_POST_LP_ALPHA,
  MODAL_F32_POST_LP_L,
  MODAL_F32_POST_LP_R,
  MODAL_I32_LIM_MODE,
  MODAL_I32_MONO,
  MODAL_I32_QUAD_COUNT,
  MODAL_I32_SVF_ENABLE,
  type ModalSimdInstance,
  modalSimdLoader,
};

let disabledForTest = false;

/** Instantiates a shared Fixed-Width v128 SIMD modal bank for `AmbientMusicVoice`. */
export function createMusicModalInstance(): ModalSimdInstance {
  return createModalSimdInstance(disabledForTest);
}

/** Toggles WASM execution in tests so pure-TS fallback and parity suites remain covered. */
export function setMusicWasmDisabledForTest(disabled: boolean): void {
  disabledForTest = disabled;
}

/** Returns whether WASM execution is enabled for tests. */
export function isMusicWasmDisabledForTest(): boolean {
  return disabledForTest;
}

/** Returns true when synchronous WAT/WASM AmbientMusicVoice acceleration is available and enabled. */
export function isMusicWasmActive(): boolean {
  if (disabledForTest) return false;
  return modalSimdLoader.getModule() !== null;
}

/** Returns the compiled shared modal-SIMD WASM byte length when loaded, or `0`. */
export function getMusicWasmByteLength(): number {
  if (!isMusicWasmActive()) return 0;
  return modalSimdLoader.getBytes().byteLength;
}

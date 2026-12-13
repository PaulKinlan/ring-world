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

let disabledForTest = false;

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

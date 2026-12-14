// Consolidated noise-svf-SIMD + fdn-SIMD bridge for `packages/audio/src/habitat-acoustics/engine.ts`.
import {
  createFdnSimdInstance,
  FDN_F32_CEIL,
  FDN_F32_DAMP,
  FDN_F32_FB4,
  FDN_F32_IN_LW4,
  FDN_F32_IN_RW4,
  FDN_F32_KNEE,
  FDN_F32_PEAK,
  FDN_F32_WET,
  FDN_F32_WET_ALPHA,
  FDN_F32_WET_TGT,
  FDN_I32_HAS_RIGHT,
  FDN_I32_MODE,
  FDN_I32_MONO,
  FDN_SIMD_MAX_FRAMES,
  type FdnSimdInstance,
  fdnSimdLoader,
  runFdnSimdTs,
} from '../../dsp-wasm/fdn-simd/index.ts';
import {
  createNoiseSvfSimdInstance,
  type NoiseSvfSimdInstance,
  NSVF_AUX_ACTIVE,
  NSVF_AUX_DECAY,
  NSVF_AUX_ENV,
  NSVF_AUX_INC,
  NSVF_AUX_PANL,
  NSVF_AUX_PANR,
  NSVF_AUX_PHASE,
  NSVF_AUX_SWEEP,
  NSVF_AUX_TARGET,
  NSVF_F32_CEIL,
  NSVF_F32_KNEE,
  NSVF_F32_MASTER_ALPHA,
  NSVF_F32_MASTER_ENV,
  NSVF_F32_MASTER_TGT,
  NSVF_F32_PEAK,
  NSVF_I32_AUX_QUADS,
  NSVF_I32_CASCADE2,
  NSVF_I32_MONO,
  noiseSvfSimdLoader,
  runNoiseSvfSimdTs,
} from '../../dsp-wasm/noise-svf-simd/index.ts';

export const HABITAT_ACOUSTICS_WASM_MAX_BYTES = 4096;
export const HABITAT_ACOUSTICS_CHUNK_FRAMES = FDN_SIMD_MAX_FRAMES;
export const HABITAT_ACOUSTICS_WORKLET_FRAMES = 128;

export {
  FDN_F32_CEIL,
  FDN_F32_DAMP,
  FDN_F32_FB4,
  FDN_F32_IN_LW4,
  FDN_F32_IN_RW4,
  FDN_F32_KNEE,
  FDN_F32_PEAK,
  FDN_F32_WET,
  FDN_F32_WET_ALPHA,
  FDN_F32_WET_TGT,
  FDN_I32_HAS_RIGHT,
  FDN_I32_MODE,
  FDN_I32_MONO,
  type FdnSimdInstance,
  fdnSimdLoader,
  type NoiseSvfSimdInstance,
  NSVF_AUX_ACTIVE,
  NSVF_AUX_DECAY,
  NSVF_AUX_ENV,
  NSVF_AUX_INC,
  NSVF_AUX_PANL,
  NSVF_AUX_PANR,
  NSVF_AUX_PHASE,
  NSVF_AUX_SWEEP,
  NSVF_AUX_TARGET,
  NSVF_F32_CEIL,
  NSVF_F32_KNEE,
  NSVF_F32_MASTER_ALPHA,
  NSVF_F32_MASTER_ENV,
  NSVF_F32_MASTER_TGT,
  NSVF_F32_PEAK,
  NSVF_I32_AUX_QUADS,
  NSVF_I32_CASCADE2,
  NSVF_I32_MONO,
  noiseSvfSimdLoader,
  runFdnSimdTs,
  runNoiseSvfSimdTs,
};

let wasmDisabledForTest = false;

export function createHabitatAcousticsNsvf(seed: number): NoiseSvfSimdInstance {
  return createNoiseSvfSimdInstance(wasmDisabledForTest, seed);
}

export function createHabitatAcousticsFdn(
  delays: readonly [number, number, number, number],
): FdnSimdInstance {
  return createFdnSimdInstance(delays, wasmDisabledForTest);
}

export function isHabitatAcousticsWasmDisabledForTest(): boolean {
  return wasmDisabledForTest;
}

export function setHabitatAcousticsWasmDisabledForTest(disabled: boolean): void {
  wasmDisabledForTest = disabled;
}

export function resetHabitatAcousticsWasmForTest(): void {
  wasmDisabledForTest = false;
  noiseSvfSimdLoader.resetForTests();
  fdnSimdLoader.resetForTests();
}

export function isHabitatAcousticsWasmActive(): boolean {
  if (wasmDisabledForTest) return false;
  return noiseSvfSimdLoader.getModule() !== null && fdnSimdLoader.getModule() !== null;
}

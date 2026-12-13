// Consolidated noise-svf-SIMD bridge for `packages/audio/src/cave-drip/engine.ts`.
import {
  createNoiseSvfSimdInstance,
  NOISE_SVF_MAX_FRAMES,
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
  NSVF_F32_ALPHA4,
  NSVF_F32_CEIL,
  NSVF_F32_ENV4,
  NSVF_F32_KNEE,
  NSVF_F32_MASTER_ALPHA,
  NSVF_F32_MASTER_ENV,
  NSVF_F32_MASTER_LP_ALPHA,
  NSVF_F32_MASTER_TGT,
  NSVF_F32_PEAK,
  NSVF_F32_TGT_ENV4,
  NSVF_I32_AUX_QUADS,
  NSVF_I32_MONO,
  noiseSvfSimdLoader,
  runNoiseSvfSimdTs,
} from '../../dsp-wasm/noise-svf-simd/index.ts';

export const CAVE_DRIP_WASM_MAX_BYTES = 4096;
export const CAVE_DRIP_WASM_MAX_FRAMES = NOISE_SVF_MAX_FRAMES;

export {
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
  NSVF_F32_ALPHA4,
  NSVF_F32_CEIL,
  NSVF_F32_ENV4,
  NSVF_F32_KNEE,
  NSVF_F32_MASTER_ALPHA,
  NSVF_F32_MASTER_ENV,
  NSVF_F32_MASTER_LP_ALPHA,
  NSVF_F32_MASTER_TGT,
  NSVF_F32_PEAK,
  NSVF_F32_TGT_ENV4,
  NSVF_I32_AUX_QUADS,
  NSVF_I32_MONO,
  noiseSvfSimdLoader,
  runNoiseSvfSimdTs,
};

let wasmEnabled = true;

export function setCaveDripWasmEnabled(enabled: boolean): void {
  wasmEnabled = Boolean(enabled);
}

export function isCaveDripWasmEnabled(): boolean {
  return wasmEnabled;
}

export function isCaveDripWasmAvailable(): boolean {
  return wasmEnabled && noiseSvfSimdLoader.getModule() !== null;
}

export function resetCaveDripWasmForTests(): void {
  wasmEnabled = true;
  noiseSvfSimdLoader.resetForTests();
}

export function createCaveDripNsvf(seed: number): NoiseSvfSimdInstance {
  return createNoiseSvfSimdInstance(!wasmEnabled, seed);
}

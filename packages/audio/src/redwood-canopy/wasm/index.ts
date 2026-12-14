// Consolidated noise-svf-SIMD bridge for `packages/audio/src/redwood-canopy/engine.ts`.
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
  NSVF_F32_CEIL,
  NSVF_F32_ENV4,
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

export const REDWOOD_CANOPY_WASM_MAX_BYTES = 4096;
export const REDWOOD_CANOPY_WASM_MAX_FRAMES = NOISE_SVF_MAX_FRAMES;
export const REDWOOD_CANOPY_WASM_PAGE_BYTES = 65_536;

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
  NSVF_F32_CEIL,
  NSVF_F32_ENV4,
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
};

let wasmEnabled = true;

export function setRedwoodCanopyWasmEnabled(enabled: boolean): void {
  wasmEnabled = Boolean(enabled);
}

export function isRedwoodCanopyWasmEnabled(): boolean {
  return wasmEnabled;
}

export function isRedwoodCanopyWasmAvailable(): boolean {
  return noiseSvfSimdLoader.getModule() !== null;
}

export function resetRedwoodCanopyWasmForTests(): void {
  wasmEnabled = true;
  noiseSvfSimdLoader.resetForTests();
}

export function createRedwoodCanopyNsvf(seed: number): NoiseSvfSimdInstance {
  return createNoiseSvfSimdInstance(!wasmEnabled, seed);
}

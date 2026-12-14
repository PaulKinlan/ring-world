// Consolidated noise-svf-SIMD bridge for `packages/audio/src/alpine-glacier/engine.ts`.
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
  NSVF_U32_RNG4,
  noiseSvfSimdLoader,
  runNoiseSvfSimdTs,
} from '../../dsp-wasm/noise-svf-simd/index.ts';

export const ALPINE_GLACIER_WASM_MAX_FRAMES = NOISE_SVF_MAX_FRAMES;
export const ALPINE_GLACIER_WASM_MAX_BYTES = 4096;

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
  NSVF_U32_RNG4,
  noiseSvfSimdLoader,
  runNoiseSvfSimdTs,
};

let forceTsFallback = false;

export function setForceAlpineGlacierTsFallback(force: boolean): void {
  forceTsFallback = Boolean(force);
}

export function isAlpineGlacierTsFallbackForced(): boolean {
  return forceTsFallback;
}

export function resetAlpineGlacierWasmForTests(): void {
  forceTsFallback = false;
  noiseSvfSimdLoader.resetForTests();
}

export function isAlpineGlacierWasmActive(): boolean {
  return !forceTsFallback && noiseSvfSimdLoader.isAvailable();
}

export function createAlpineGlacierNsvf(seed: number): NoiseSvfSimdInstance {
  return createNoiseSvfSimdInstance(forceTsFallback, seed);
}

// Consolidated noise-svf-SIMD bridge for `packages/audio/src/volcanic-geothermal/engine.ts`.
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
  NSVF_F32_BAND2_GAIN,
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

export const VOLCANIC_GEOTHERMAL_WASM_MAX_FRAMES = NOISE_SVF_MAX_FRAMES;
export const VOLCANIC_GEOTHERMAL_WASM_MAX_BYTES = 4096;
export const VOLCANIC_GEOTHERMAL_WASM_MAX_PAGES = 1;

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
  NSVF_F32_BAND2_GAIN,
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

let forceTsFallback = false;

export function setForceVolcanicGeothermalTsFallback(force: boolean): void {
  forceTsFallback = Boolean(force);
}

export function isVolcanicGeothermalWasmAvailable(): boolean {
  return !forceTsFallback && noiseSvfSimdLoader.getModule() !== null;
}

export function isVolcanicGeothermalWasmEnabled(): boolean {
  return !forceTsFallback;
}

export function resetVolcanicGeothermalWasmForTests(): void {
  forceTsFallback = false;
  noiseSvfSimdLoader.resetForTests();
}

export function createVolcanicGeothermalNsvf(seed: number): NoiseSvfSimdInstance {
  return createNoiseSvfSimdInstance(forceTsFallback, seed);
}

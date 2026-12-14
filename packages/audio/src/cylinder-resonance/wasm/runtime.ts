// Consolidated noise-svf-SIMD bridge for `packages/audio/src/cylinder-resonance/engine.ts`.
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

export const CYLINDER_RESONANCE_WASM_MAX_FRAMES = NOISE_SVF_MAX_FRAMES;
export const CYLINDER_RESONANCE_WASM_MAX_BYTES = 4096;

export {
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
};

let forceTsFallback = false;

/** Returns whether shared Fixed-Width v128 SIMD WASM acceleration is currently active. */
export function isCylinderResonanceWasmActive(): boolean {
  if (forceTsFallback) return false;
  return noiseSvfSimdLoader.getModule() !== null;
}

/** Forces TS fallback execution in tests without touching global state. */
export function setForceCylinderResonanceTsFallback(force: boolean): void {
  forceTsFallback = force;
}

/** Returns whether TS fallback is currently forced via test toggle. */
export function isCylinderResonanceTsFallbackForced(): boolean {
  return forceTsFallback;
}

/** Clears cached WASM loader state for unit tests. */
export function resetCylinderResonanceWasmForTests(): void {
  forceTsFallback = false;
  noiseSvfSimdLoader.resetForTests();
}

/** Creates an isolated shared noise-SVF SIMD instance for one `CylinderResonanceEngine`. */
export function createCylinderResonanceNoiseSvf(seed: number): NoiseSvfSimdInstance {
  return createNoiseSvfSimdInstance(forceTsFallback, seed);
}

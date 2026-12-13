// Thin adapter binding `ambience` to the shared `dsp-wasm/noise-svf-simd` v128 SIMD kernel.
import {
  createNoiseSvfSimdInstance,
  NOISE_SVF_MAX_FRAMES,
  type NoiseSvfSimdInstance,
  noiseSvfSimdLoader,
} from '../../dsp-wasm/noise-svf-simd/index.ts';

export const AMBIENCE_WASM_MAX_CHUNK = NOISE_SVF_MAX_FRAMES;

export function setForceAmbienceTsFallback(force: boolean): void {
  noiseSvfSimdLoader.setDisabledForTest(force);
}

export function resetAmbienceWasmCacheForTest(): void {
  noiseSvfSimdLoader.resetForTests();
}

export function isAmbienceWasmActive(): boolean {
  return noiseSvfSimdLoader.isAvailable();
}

export function createAmbienceSimdRuntime(seed: number): NoiseSvfSimdInstance {
  return createNoiseSvfSimdInstance(false, seed);
}

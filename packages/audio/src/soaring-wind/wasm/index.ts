// Thin adapter binding `soaring-wind` to the shared `dsp-wasm/noise-svf-simd` v128 SIMD kernel.
import {
  createNoiseSvfSimdInstance,
  NOISE_SVF_MAX_FRAMES,
  type NoiseSvfSimdInstance,
  noiseSvfSimdLoader,
} from '../../dsp-wasm/noise-svf-simd/index.ts';

export const SOARING_WIND_MAX_WASM_BLOCK = NOISE_SVF_MAX_FRAMES;

export function setSoaringWindWasmFallbackForTest(disabled: boolean): void {
  noiseSvfSimdLoader.setDisabledForTest(disabled);
}

export function resetSoaringWindWasmCacheForTests(): void {
  noiseSvfSimdLoader.resetForTests();
}

export function isSoaringWindWasmAvailable(): boolean {
  return noiseSvfSimdLoader.isAvailable();
}

export function getSoaringWindWasmBytes(): Uint8Array {
  return noiseSvfSimdLoader.getBytes();
}

export type SoaringWindWasmRuntime = NoiseSvfSimdInstance;

export function createSoaringWindWasmRuntime(
  forceTs = false,
  seed = 0x5c2b_7a19,
): NoiseSvfSimdInstance {
  return createNoiseSvfSimdInstance(forceTs, seed);
}

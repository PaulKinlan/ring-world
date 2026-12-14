// Thin adapter binding `water-acoustics` to the shared `dsp-wasm/noise-svf-simd` v128 SIMD kernel.
import {
  createNoiseSvfSimdInstance,
  NOISE_SVF_MAX_FRAMES,
  type NoiseSvfSimdInstance,
  noiseSvfSimdLoader,
} from '../../dsp-wasm/noise-svf-simd/index.ts';

export const WATER_ACOUSTICS_WASM_MAX_FRAMES = NOISE_SVF_MAX_FRAMES;
export const WATER_ACOUSTICS_WASM_MAX_BYTES = 4096;
export const WATER_ACOUSTICS_WASM_MAX_PAGES = 1;

export function setForceWaterAcousticsTsFallback(force: boolean): void {
  noiseSvfSimdLoader.setDisabledForTest(force);
}

export function resetWaterAcousticsWasmForTests(): void {
  noiseSvfSimdLoader.resetForTests();
}

export function isWaterAcousticsWasmActive(): boolean {
  return noiseSvfSimdLoader.isAvailable();
}

export function getWaterAcousticsWasmBytes(): Uint8Array {
  return noiseSvfSimdLoader.getBytes();
}

export function getWaterAcousticsWasmModule(): WebAssembly.Module | null {
  return noiseSvfSimdLoader.getModule();
}

export type WaterAcousticsWasmKernel = NoiseSvfSimdInstance;

export function createWaterAcousticsSimdKernel(seed = 0x2468_ace1): NoiseSvfSimdInstance {
  return createNoiseSvfSimdInstance(false, seed);
}

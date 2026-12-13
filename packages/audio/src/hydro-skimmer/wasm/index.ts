// Thin adapter binding `hydro-skimmer` to the shared `dsp-wasm/noise-svf-simd` v128 SIMD kernel.
import {
  createNoiseSvfSimdInstance,
  NOISE_SVF_MAX_FRAMES,
  type NoiseSvfSimdInstance,
  noiseSvfSimdLoader,
} from '../../dsp-wasm/noise-svf-simd/index.ts';

export const HYDRO_SKIMMER_WASM_MAX_FRAMES = NOISE_SVF_MAX_FRAMES;
export const HYDRO_SKIMMER_WASM_MAX_BYTES = 4096;
export const HYDRO_SKIMMER_WASM_MAX_PAGES = 1;

export function setForceHydroSkimmerTsFallback(force: boolean): void {
  noiseSvfSimdLoader.setDisabledForTest(force);
}

export function resetHydroSkimmerWasmForTests(): void {
  noiseSvfSimdLoader.resetForTests();
}

export function isHydroSkimmerWasmActive(): boolean {
  return noiseSvfSimdLoader.isAvailable();
}

export function getHydroSkimmerWasmBytes(): Uint8Array {
  return noiseSvfSimdLoader.getBytes();
}

export function getHydroSkimmerWasmModule(): WebAssembly.Module | null {
  return noiseSvfSimdLoader.getModule();
}

export type HydroSkimmerWasmKernel = NoiseSvfSimdInstance;

export function createHydroSkimmerSimdKernel(seed = 0x1357_9bdf): NoiseSvfSimdInstance {
  return createNoiseSvfSimdInstance(false, seed);
}

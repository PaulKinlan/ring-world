// Thin adapter binding `builders-gate` to the shared `dsp-wasm/modal-simd` v128 SIMD kernel.
import {
  createModalSimdInstance,
  MODAL_SIMD_MAX_FRAMES,
  type ModalSimdInstance,
  modalSimdLoader,
} from '../../dsp-wasm/modal-simd/index.ts';

export const BUILDERS_GATE_WASM_MAX_FRAMES = MODAL_SIMD_MAX_FRAMES;
export const BUILDERS_GATE_WASM_MAX_BYTES = 4096;
export const BUILDERS_GATE_WASM_MAX_PAGES = 1;

export function setForceBuildersGateTsFallback(force: boolean): void {
  modalSimdLoader.setDisabledForTest(force);
}

export function resetBuildersGateWasmForTests(): void {
  modalSimdLoader.resetForTests();
}

export function isBuildersGateWasmActive(): boolean {
  return modalSimdLoader.isAvailable();
}

export function getBuildersGateWasmBytes(): Uint8Array {
  return modalSimdLoader.getBytes();
}

export function getBuildersGateWasmModule(): WebAssembly.Module | null {
  return modalSimdLoader.getModule();
}

export type BuildersGateWasmKernel = ModalSimdInstance;

export function createBuildersGateSimdKernel(): ModalSimdInstance {
  return createModalSimdInstance(false);
}

// Thin adapter binding `aurora-choir` to the shared `dsp-wasm/modal-simd` v128 SIMD kernel.
import {
  createModalSimdInstance,
  MODAL_SIMD_MAX_FRAMES,
  type ModalSimdInstance,
  modalSimdLoader,
} from '../../dsp-wasm/modal-simd/index.ts';

export const AURORA_CHOIR_WASM_MAX_FRAMES = MODAL_SIMD_MAX_FRAMES;
export const AURORA_CHOIR_WASM_MAX_BYTES = 4096;
export const AURORA_CHOIR_WASM_MAX_PAGES = 1;

export function setAuroraChoirWasmEnabled(enabled: boolean): void {
  modalSimdLoader.setDisabledForTest(!enabled);
}

export function isAuroraChoirWasmEnabled(): boolean {
  return !modalSimdLoader.isDisabledForTest();
}

export function resetAuroraChoirWasmForTests(): void {
  modalSimdLoader.resetForTests();
}

export function isAuroraChoirWasmAvailable(): boolean {
  return modalSimdLoader.isAvailable();
}

export function getAuroraChoirWasmBytes(): Uint8Array {
  return modalSimdLoader.getBytes();
}

export function getAuroraChoirWasmModule(): WebAssembly.Module | null {
  return modalSimdLoader.getModule();
}

export type AuroraChoirWasmKernel = ModalSimdInstance;

export function createAuroraChoirSimdKernel(): ModalSimdInstance {
  return createModalSimdInstance(false);
}

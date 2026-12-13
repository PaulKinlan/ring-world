// Thin adapter binding `stings` to the shared `dsp-wasm/modal-simd` v128 SIMD kernel.
import {
  createModalSimdInstance,
  MODAL_SIMD_MAX_FRAMES,
  type ModalSimdInstance,
  modalSimdLoader,
} from '../../dsp-wasm/modal-simd/index.ts';

export const MAX_STING_PARTIALS = 6;
export const STING_WASM_CHUNK_FRAMES = MODAL_SIMD_MAX_FRAMES;

export function getStingWasmByteLength(): number {
  return modalSimdLoader.byteLength;
}

export function setStingWasmDisabledForTest(disabled: boolean): void {
  modalSimdLoader.setDisabledForTest(disabled);
}

export function isStingWasmDisabledForTest(): boolean {
  return modalSimdLoader.isDisabledForTest();
}

export function isStingWasmAvailable(): boolean {
  return modalSimdLoader.isAvailable();
}

export type StingWasmInstance = ModalSimdInstance;

export function createStingWasmInstance(): ModalSimdInstance | null {
  if (modalSimdLoader.isDisabledForTest()) return null;
  const inst = createModalSimdInstance(false);
  return inst.usingWasm ? inst : null;
}

export function createStingTsInstance(): ModalSimdInstance {
  return createModalSimdInstance(true);
}

// Consolidated modal-SIMD bridge for `packages/audio/src/chimes/voice.ts`.
import {
  createModalSimdInstance,
  MODAL_SIMD_MAX_FRAMES,
  type ModalSimdInstance,
  modalSimdLoader,
} from '../../dsp-wasm/modal-simd/index.ts';

export const CHIME_WASM_MAX_BYTES = 4096;
export const CHIME_WASM_TUBE_COUNT = 5;
export const CHIME_WASM_CHUNK_FRAMES = MODAL_SIMD_MAX_FRAMES;

let disabledForTest = false;

export function setChimeWasmDisabledForTest(disabled: boolean): void {
  disabledForTest = Boolean(disabled);
}

export function isChimeWasmActive(): boolean {
  return !disabledForTest && modalSimdLoader.getModule() !== null;
}

export function getChimeWasmByteLength(): number {
  return modalSimdLoader.getModule() ? modalSimdLoader.getBytes().byteLength : 0;
}

export function createChimeModalInstance(): ModalSimdInstance {
  return createModalSimdInstance(disabledForTest);
}

export type { ModalSimdInstance };
export { modalSimdLoader };

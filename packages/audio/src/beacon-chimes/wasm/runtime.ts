// Shared `dsp-wasm/modal-simd` WASM bridge for `BeaconChimesEngine`.
import {
  createModalSimdInstance,
  MODAL_SIMD_MAX_FRAMES,
  type ModalSimdInstance,
  modalSimdLoader,
} from '../../dsp-wasm/modal-simd/index.ts';

export const BEACON_CHIMES_WASM_MAX_FRAMES = MODAL_SIMD_MAX_FRAMES;
export const BEACON_CHIMES_WASM_MAX_BYTES = 4096;

export function setForceBeaconChimesTsFallback(force: boolean): void {
  modalSimdLoader.setDisabledForTest(force);
}

export function isBeaconChimesTsFallbackForced(): boolean {
  return modalSimdLoader.isDisabledForTest();
}

export function resetBeaconChimesWasmForTests(): void {
  modalSimdLoader.resetForTests();
}

export function isBeaconChimesWasmActive(): boolean {
  return modalSimdLoader.isAvailable();
}

export function getBeaconChimesWasmByteLength(): number {
  return modalSimdLoader.byteLength;
}

export function createBeaconChimesSimdViews(): ModalSimdInstance {
  return createModalSimdInstance(false);
}

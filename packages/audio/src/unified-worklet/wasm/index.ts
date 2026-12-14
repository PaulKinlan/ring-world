// Zero-allocation, AudioWorkletGlobalScope-safe WASM DSP runtime wrapper
// for `UnifiedMixerDSP` (`packages/audio/src/unified-worklet/voice.ts`).
import { createCachedWasmKernel } from '../../dsp-wasm/runtime.ts';
import { UNIFIED_WORKLET_KERNEL_WASM_B64 } from './bytes.ts';

export const UNIFIED_WORKLET_MAX_WASM_BLOCK = 4096;
const MAX_POOL_CAPACITY = 64;

const OFF_STATE_F64 = 0;
const OFF_CTRL_I32 = 256;
const OFF_TARGET_F64 = 512;
const OFF_V_ACTIVE = 1024;
const OFF_V_KIND = 1088;
const OFF_V_RELEASING = 1152;
const OFF_V_PHASE = 1280;
const OFF_V_PHASE2 = 1792;
const OFF_V_FREQ = 2304;
const OFF_V_ENV = 2560;
const OFF_V_DECAY_MUL = 2816;
const OFF_V_GAIN_L = 3072;
const OFF_V_GAIN_R = 3328;
const OFF_V_PRIORITY = 3584;
const OFF_V_AGE = 3840;
const OFF_OUT_L = 4096;
const OFF_OUT_R = 20480;

export interface UnifiedWorkletWasmExports {
  readonly mem: WebAssembly.Memory;
  processBlock(frames: number): number;
}

export interface UnifiedWorkletWasmRuntime {
  readonly exports: UnifiedWorkletWasmExports;
  readonly stateF64: Float64Array;
  readonly ctrlI32: Int32Array;
  readonly ctrlU32: Uint32Array;
  readonly targetF64: Float64Array;
  readonly vActive: Uint8Array;
  readonly vKind: Uint8Array;
  readonly vReleasing: Uint8Array;
  readonly vPhase: Float64Array;
  readonly vPhase2: Float64Array;
  readonly vFreq: Float32Array;
  readonly vEnv: Float32Array;
  readonly vDecayMul: Float32Array;
  readonly vGainL: Float32Array;
  readonly vGainR: Float32Array;
  readonly vPriority: Float32Array;
  readonly vAge: Uint32Array;
  readonly outL: Float32Array;
  readonly outR: Float32Array;
  readonly outL128: Float32Array;
  readonly outR128: Float32Array;
}

const kernel = createCachedWasmKernel(UNIFIED_WORKLET_KERNEL_WASM_B64);

/** Returns the decoded bytes of `unified-worklet-kernel.wasm` (`<= 4,096 B`). */
export function getUnifiedWorkletWasmBytes(): Uint8Array<ArrayBuffer> {
  return kernel.getBytes() as Uint8Array<ArrayBuffer>;
}

/**
 * Instantiates an isolated zero-import WASM DSP kernel instance for one
 * `UnifiedMixerDSP`, or returns `null` when unavailable or forced to fallback.
 */
export function createUnifiedWorkletWasmRuntime(): UnifiedWorkletWasmRuntime | null {
  const mod = kernel.getModule();
  if (!mod) return null;
  try {
    const inst = new WebAssembly.Instance(mod);
    const exp = inst.exports as Partial<UnifiedWorkletWasmExports>;
    if (!exp.mem || typeof exp.processBlock !== 'function') {
      return null;
    }
    const buf = exp.mem.buffer;
    const outL = new Float32Array(buf, OFF_OUT_L, UNIFIED_WORKLET_MAX_WASM_BLOCK);
    const outR = new Float32Array(buf, OFF_OUT_R, UNIFIED_WORKLET_MAX_WASM_BLOCK);
    return {
      exports: exp as UnifiedWorkletWasmExports,
      stateF64: new Float64Array(buf, OFF_STATE_F64, 31),
      ctrlI32: new Int32Array(buf, OFF_CTRL_I32, 3),
      ctrlU32: new Uint32Array(buf, OFF_CTRL_I32, 3),
      targetF64: new Float64Array(buf, OFF_TARGET_F64, 12),
      vActive: new Uint8Array(buf, OFF_V_ACTIVE, MAX_POOL_CAPACITY),
      vKind: new Uint8Array(buf, OFF_V_KIND, MAX_POOL_CAPACITY),
      vReleasing: new Uint8Array(buf, OFF_V_RELEASING, MAX_POOL_CAPACITY),
      vPhase: new Float64Array(buf, OFF_V_PHASE, MAX_POOL_CAPACITY),
      vPhase2: new Float64Array(buf, OFF_V_PHASE2, MAX_POOL_CAPACITY),
      vFreq: new Float32Array(buf, OFF_V_FREQ, MAX_POOL_CAPACITY),
      vEnv: new Float32Array(buf, OFF_V_ENV, MAX_POOL_CAPACITY),
      vDecayMul: new Float32Array(buf, OFF_V_DECAY_MUL, MAX_POOL_CAPACITY),
      vGainL: new Float32Array(buf, OFF_V_GAIN_L, MAX_POOL_CAPACITY),
      vGainR: new Float32Array(buf, OFF_V_GAIN_R, MAX_POOL_CAPACITY),
      vPriority: new Float32Array(buf, OFF_V_PRIORITY, MAX_POOL_CAPACITY),
      vAge: new Uint32Array(buf, OFF_V_AGE, MAX_POOL_CAPACITY),
      outL,
      outR,
      outL128: outL.subarray(0, 128),
      outR128: outR.subarray(0, 128),
    };
  } catch {
    return null;
  }
}

/** Forces pure TypeScript fallback in tests without mutating globals. */
export function setUnifiedWorkletWasmFallbackForTest(disabled: boolean): void {
  kernel.setDisabledForTest(disabled);
}

/** Checks whether the WASM kernel can currently be instantiated. */
export function isUnifiedWorkletWasmAvailable(): boolean {
  return kernel.isAvailable();
}

/** Clears cached WASM module & bytes so runtime availability can be re-tested cleanly. */
export function resetUnifiedWorkletWasmCacheForTests(): void {
  kernel.resetForTests();
}

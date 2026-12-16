// Synchronous WebAssembly runtime & TS fallback bridge for `@arcward/sim` player capsule
// (`packages/sim/src/player/wasm.ts`, #1797, pruned #6593).
//
// `capsule-kernel.wasm` is <= 4,096 B with zero external imports so
// `new WebAssembly.Module` compiles synchronously on main threads, Web Workers, and Node.
// Environments blocking runtime Wasm compilation (e.g. Cloudflare Workers) fall back transparently.
import { CAPSULE_KERNEL_WASM_B64 } from './wasm/bytes.ts';

export interface CapsuleKernelExports {
  mem: WebAssembly.Memory;
  isWalkableNormal(nx: number, ny: number, nz: number): number;
  stepCapsuleFlatBatch(
    ticks: number,
    hM: number,
    c: number,
    gravityG: number,
    moveS: number,
    moveU: number,
    jumpPeriod: number,
    dtS: number,
  ): number;
  beginCapsuleStep(g: number, wishS: number, wishU: number, jumpPressed: number, dtS: number): void;
  resolveSlideHit(
    hitS: number,
    hitU: number,
    hitH: number,
    rawNs: number,
    rawNu: number,
    rawNh: number,
  ): number;
}

export interface CapsuleWasmRuntime {
  readonly byteLength: number;
  readonly exports: CapsuleKernelExports;
  /** `ST_F64[13]` at byte 0: originTs0/S/U/H, localS/U/H, velS/U/H, gnS/U/H. */
  readonly stF64: Float64Array;
  /** `ST_I32[6]` at byte 104: grounded, onSteepSlope, rebaseCount, startedGrounded, jumped, landedWalkable. */
  readonly stI32: Int32Array;
  /** `SLIDE_F64[16]` at byte 256: remS/U/H, curS/U/H, landNs/u/h, startS/U, hitSteepFlag, normOut0/1/2. */
  readonly slideF64: Float64Array;
}

export const CAPSULE_WASM_IDLE_MS = 1000;

let cachedModule: WebAssembly.Module | null = null;
let cachedRuntime: CapsuleWasmRuntime | null | undefined;
let cachedBuffer: ArrayBufferLike | null = null;
let forceTsFallback = false;
let idleTimer: ReturnType<typeof setTimeout> | null = null;

function clearIdleTimer(): void {
  if (idleTimer !== null) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
}

function touchIdleTimer(): void {
  clearIdleTimer();
  if (typeof setTimeout !== 'function') return;
  const next = setTimeout(() => {
    idleTimer = null;
    disposeCapsuleWasmInstance();
  }, CAPSULE_WASM_IDLE_MS);
  if (typeof next === 'object' && next !== null && 'unref' in next) {
    (next as { unref?: () => void }).unref?.();
  }
  idleTimer = next;
}

/** Releases the live 64 KiB linear memory instance on idle while retaining the compiled Module. */
export function disposeCapsuleWasmInstance(): void {
  clearIdleTimer();
  cachedRuntime = undefined;
  cachedBuffer = null;
}

/** Clears cached Module and instance state cleanly for unit tests. */
export function resetCapsuleWasmCacheForTests(): void {
  clearIdleTimer();
  forceTsFallback = false;
  cachedModule = null;
  cachedRuntime = undefined;
  cachedBuffer = null;
}

export function setForceCapsuleTsFallback(fallback: boolean): void {
  forceTsFallback = Boolean(fallback);
}

export function isCapsuleWasmActive(): boolean {
  return getCapsuleWasmRuntime() !== null;
}

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function bindRuntimeViews(exports: CapsuleKernelExports, byteLength: number): CapsuleWasmRuntime {
  const buf = exports.mem.buffer;
  cachedBuffer = buf;
  return {
    byteLength,
    exports,
    stF64: new Float64Array(buf, 0, 13),
    stI32: new Int32Array(buf, 104, 6),
    slideF64: new Float64Array(buf, 256, 16),
  };
}

export function getCapsuleWasmRuntime(): CapsuleWasmRuntime | null {
  if (forceTsFallback) return null;
  if (cachedRuntime !== undefined) {
    if (cachedRuntime !== null) {
      if (cachedRuntime.exports.mem.buffer !== cachedBuffer) {
        cachedRuntime = bindRuntimeViews(cachedRuntime.exports, cachedRuntime.byteLength);
      }
      touchIdleTimer();
    }
    return cachedRuntime;
  }
  if (typeof WebAssembly !== 'object' || typeof atob !== 'function') {
    cachedRuntime = null;
    return null;
  }
  try {
    const bytes = decodeBase64(CAPSULE_KERNEL_WASM_B64);
    if (!cachedModule) {
      cachedModule = new WebAssembly.Module(bytes);
    }
    const inst = new WebAssembly.Instance(cachedModule);
    const exports = inst.exports as unknown as CapsuleKernelExports;
    cachedRuntime = bindRuntimeViews(exports, bytes.byteLength);
    touchIdleTimer();
    return cachedRuntime;
  } catch {
    cachedRuntime = null;
    return null;
  }
}

// Zero-import synchronous WASM kernel wrapper for `sim/replay` binary crash-replay encoder
// (`packages/sim/src/replay/codec.ts`). Falls back cleanly to pure TS on runtimes without
// synchronous `WebAssembly.Module` compilation (`workerd`).
import type { CrashReplayTick } from './types.ts';
import { REPLAY_KERNEL_WASM_B64 } from './wasm/bytes.ts';

const OFF_STATE = 0x00100;
const OFF_RAW = 0x00200;
const OFF_STR = 0x04200;
const OFF_TICKS = 0x10000;

export const MAX_WASM_RAW_BYTES = 16_384;
export const MAX_WASM_STR_BYTES = 22_528;
const TICK_BYTE_STRIDE = 32;
const TICK_I32_STRIDE = 8;

const FLAG_DT = 1 << 0;
const FLAG_MODE = 1 << 1;
const FLAG_MODE_FLY = 1 << 2;
const FLAG_FLY_SPEED = 1 << 3;

const textDecoder = new TextDecoder('ascii');

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  if (typeof atob === 'function') {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  const tbl = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const clean = b64.replace(/=+$/, '');
  const out = new Uint8Array((clean.length * 3) >> 2);
  let p = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const a = tbl.indexOf(clean[i] ?? 'A');
    const b = tbl.indexOf(clean[i + 1] ?? 'A');
    const c = i + 2 < clean.length ? tbl.indexOf(clean[i + 2] ?? 'A') : 0;
    const d = i + 3 < clean.length ? tbl.indexOf(clean[i + 3] ?? 'A') : 0;
    out[p++] = (a << 2) | (b >> 4);
    if (i + 2 < clean.length) out[p++] = ((b & 15) << 4) | (c >> 2);
    if (i + 3 < clean.length) out[p++] = ((c & 3) << 6) | d;
  }
  return out;
}

/** Decoded bytes of the zero-import crash replay WASM codec kernel. */
export function getReplayCodecWasmBytes(): Uint8Array<ArrayBuffer> {
  return decodeBase64(REPLAY_KERNEL_WASM_B64);
}

interface ReplayWasmExports {
  mem: WebAssembly.Memory;
  encodeReplayTicks(
    tickCount: number,
    initialButtons: number,
    tickBudget: number,
    outOffset: number,
  ): number;
  encodeBase64Url(rawLen: number): number;
}

interface ReplayWasmKernel {
  readonly exports: ReplayWasmExports;
  lastBuf: ArrayBuffer;
  stateI32: Int32Array;
  rawU8: Uint8Array;
  rawView: DataView;
  strU8: Uint8Array;
  ticksI32: Int32Array;
  ticksF32: Float32Array;
}

function refreshViews(kernel: ReplayWasmKernel): void {
  const buf = kernel.exports.mem.buffer;
  if (kernel.lastBuf === buf) return;
  kernel.lastBuf = buf;
  kernel.stateI32 = new Int32Array(buf, OFF_STATE, 2);
  kernel.rawU8 = new Uint8Array(buf, OFF_RAW, MAX_WASM_RAW_BYTES);
  kernel.rawView = new DataView(buf, OFF_RAW, MAX_WASM_RAW_BYTES);
  kernel.strU8 = new Uint8Array(buf, OFF_STR, MAX_WASM_STR_BYTES);
  const tickBytes = buf.byteLength - OFF_TICKS;
  kernel.ticksI32 = new Int32Array(buf, OFF_TICKS, tickBytes >> 2);
  kernel.ticksF32 = new Float32Array(buf, OFF_TICKS, tickBytes >> 2);
}

function ensureTickCapacity(kernel: ReplayWasmKernel, neededTicks: number): boolean {
  const buf = kernel.exports.mem.buffer;
  const availTicks = ((buf.byteLength - OFF_TICKS) / TICK_BYTE_STRIDE) | 0;
  if (neededTicks <= availTicks) {
    refreshViews(kernel);
    return true;
  }
  const needBytes = OFF_TICKS + neededTicks * TICK_BYTE_STRIDE;
  const needPages = Math.ceil(needBytes / 65_536);
  const curPages = (buf.byteLength / 65_536) | 0;
  const delta = needPages - curPages;
  if (delta > 0) {
    try {
      kernel.exports.mem.grow(delta);
    } catch {
      return false;
    }
  }
  refreshViews(kernel);
  return true;
}

export const REPLAY_WASM_IDLE_MS = 1000;

let cachedModule: WebAssembly.Module | null | undefined;
let cachedKernel: ReplayWasmKernel | null | undefined;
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
    disposeReplayCodecWasmInstance();
  }, REPLAY_WASM_IDLE_MS);
  if (typeof next === 'object' && next !== null && 'unref' in next) {
    (next as { unref?: () => void }).unref?.();
  }
  idleTimer = next;
}

function initReplayWasmKernel(): ReplayWasmKernel | null {
  try {
    if (cachedModule === undefined) {
      const wasmBytes = getReplayCodecWasmBytes();
      cachedModule = new WebAssembly.Module(wasmBytes);
    }
    if (!cachedModule) return null;
    const inst = new WebAssembly.Instance(cachedModule);
    const exports = inst.exports as Partial<ReplayWasmExports>;
    if (
      !exports.mem ||
      typeof exports.encodeReplayTicks !== 'function' ||
      typeof exports.encodeBase64Url !== 'function'
    ) {
      return null;
    }
    const buf = exports.mem.buffer;
    const tickBytes = buf.byteLength - OFF_TICKS;
    return {
      exports: exports as ReplayWasmExports,
      lastBuf: buf,
      stateI32: new Int32Array(buf, OFF_STATE, 2),
      rawU8: new Uint8Array(buf, OFF_RAW, MAX_WASM_RAW_BYTES),
      rawView: new DataView(buf, OFF_RAW, MAX_WASM_RAW_BYTES),
      strU8: new Uint8Array(buf, OFF_STR, MAX_WASM_STR_BYTES),
      ticksI32: new Int32Array(buf, OFF_TICKS, tickBytes >> 2),
      ticksF32: new Float32Array(buf, OFF_TICKS, tickBytes >> 2),
    };
  } catch {
    cachedModule = null;
    return null;
  }
}

function getReplayWasmKernel(): ReplayWasmKernel | null {
  if (cachedModule === null) return null;
  if (cachedKernel == null) {
    cachedKernel = initReplayWasmKernel();
  }
  if (cachedKernel) refreshViews(cachedKernel);
  return cachedKernel;
}

/**
 * Releases the live WASM replay linear memory instance while keeping the compiled
 * `WebAssembly.Module` cached so subsequent calls re-instantiate without recompilation.
 */
export function disposeReplayCodecWasmInstance(): void {
  clearIdleTimer();
  cachedKernel = undefined;
}

/** Current live WASM replay linear memory size in bytes (`0` when idle-disposed). */
export function getReplayCodecWasmMemoryBytes(): number {
  return cachedKernel ? cachedKernel.exports.mem.buffer.byteLength : 0;
}

/** Clears both the cached synchronous WASM module and instance so fallback can be tested. */
export function resetReplayCodecWasmCacheForTests(): void {
  clearIdleTimer();
  cachedModule = undefined;
  cachedKernel = undefined;
}

function clampU8Codec(v: number): number {
  if (!Number.isFinite(v) || v <= 0) return 0;
  return v >= 255 ? 255 : Math.trunc(v);
}

function clampI32Codec(v: number): number {
  if (!Number.isFinite(v)) return 0;
  if (v >= 2147483647) return 2147483647;
  if (v <= -2147483648) return -2147483648;
  return Math.trunc(v) | 0;
}

const EMPTY_WASM_TICK: CrashReplayTick = {
  buttons: 0,
  moveX: 0,
  moveY: 0,
  dLookX: 0,
  dLookY: 0,
  dWheel: 0,
  dJumpPresses: 0,
  dFlyTogglePresses: 0,
  dSurveyPresses: 0,
};

/**
 * Encodes `ticks` (prefix-trimmed via binary search inside WASM to fit `tickBudget`) after
 * `anchorBytes` and returns the base64url ASCII string, OR returns `null` if WASM is disabled
 * or inputs exceed WASM raw/string buffer bounds (`workerd` / huge-trace fallback).
 */
export function tryEncodeCrashReplayWasm(
  anchorBytes: Uint8Array,
  anchorTick: number,
  anchorWorldTick: number,
  initialButtons: number,
  ticks: readonly CrashReplayTick[],
  tickBudget: number,
): string | null {
  const kernel = getReplayWasmKernel();
  if (!kernel) return null;
  touchIdleTimer();

  const anchorLen = anchorBytes.length;
  if (anchorLen + 1 > MAX_WASM_RAW_BYTES || anchorLen + tickBudget + 16 > MAX_WASM_RAW_BYTES) {
    return null;
  }
  if (!ensureTickCapacity(kernel, ticks.length)) return null;

  const ticksI32 = kernel.ticksI32;
  const ticksF32 = kernel.ticksF32;
  for (let i = 0; i < ticks.length; i++) {
    const raw = ticks[i] as CrashReplayTick | null | undefined;
    const t = raw && typeof raw === 'object' ? raw : EMPTY_WASM_TICK;
    const buttons = Number.isFinite(t.buttons) ? (t.buttons >>> 0) & 0xffff : 0;
    const moveX = Math.max(-128, Math.min(127, Number.isFinite(t.moveX) ? Math.trunc(t.moveX) : 0));
    const moveY = Math.max(-128, Math.min(127, Number.isFinite(t.moveY) ? Math.trunc(t.moveY) : 0));
    const dLookX = clampI32Codec(t.dLookX);
    const dLookY = clampI32Codec(t.dLookY);
    const dWheel = clampI32Codec(t.dWheel);
    const dJump = clampU8Codec(t.dJumpPresses);
    const dFly = clampU8Codec(t.dFlyTogglePresses);
    const dSurvey = clampU8Codec(t.dSurveyPresses);

    const f32Dt = t.dtS !== undefined ? Math.fround(t.dtS) : 0;
    const hasDt = t.dtS !== undefined && Number.isFinite(f32Dt) && f32Dt > 0;
    const hasMode = t.mode !== undefined;
    const modeFly = t.mode === 'fly';
    const f32FlySpeed = t.flySpeed !== undefined ? Math.fround(t.flySpeed) : 0;
    const hasFlySpeed = t.flySpeed !== undefined && Number.isFinite(f32FlySpeed);

    let flags = 0;
    if (hasDt) flags |= FLAG_DT;
    if (hasMode) {
      flags |= FLAG_MODE;
      if (modeFly) flags |= FLAG_MODE_FLY;
    }
    if (hasFlySpeed) flags |= FLAG_FLY_SPEED;

    const base = i * TICK_I32_STRIDE;
    ticksI32[base] = buttons | ((moveX & 0xff) << 16) | ((moveY & 0xff) << 24);
    ticksI32[base + 1] = dLookX;
    ticksI32[base + 2] = dLookY;
    ticksI32[base + 3] = dWheel;
    ticksI32[base + 4] = dJump | (dFly << 8) | (dSurvey << 16) | (flags << 24);
    if (hasDt) ticksF32[base + 5] = f32Dt;
    if (hasFlySpeed) ticksF32[base + 6] = f32FlySpeed;
  }

  kernel.rawU8.set(anchorBytes, 0);
  const startIdx = kernel.exports.encodeReplayTicks(
    ticks.length,
    initialButtons & 0xffff,
    tickBudget,
    anchorLen,
  );
  const tickBytesLen = kernel.stateI32[0] ?? 0;
  const totalRawLen = anchorLen + tickBytesLen;
  if (totalRawLen > MAX_WASM_RAW_BYTES) return null;

  if (startIdx !== 0 && anchorLen >= 26) {
    // Patch anchor.tick and anchor.worldTick (located 26 and 22 bytes from end of fixed anchor tail).
    kernel.rawView.setUint32(anchorLen - 26, (anchorTick + startIdx) >>> 0, true);
    kernel.rawView.setUint32(anchorLen - 22, (anchorWorldTick + startIdx) >>> 0, true);
  }

  const strLen = kernel.exports.encodeBase64Url(totalRawLen);
  const encoded = textDecoder.decode(kernel.strU8.subarray(0, strLen));
  touchIdleTimer();
  return encoded;
}

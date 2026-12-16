import { deltaPosS, type RingPos } from '@arcward/core';

let b64Lut: Int16Array | null = null;

function getB64Lut(): Int16Array {
  if (b64Lut) return b64Lut;
  const lut = new Int16Array(128).fill(-1);
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < alphabet.length; i++) {
    lut[alphabet.charCodeAt(i)] = i;
  }
  b64Lut = lut;
  return lut;
}

/** Computes exact decoded byte length for a valid base64 string without allocating. */
export function base64DecodedByteLength(b64: string): number {
  let end = b64.length;
  while (end > 0 && b64.charCodeAt(end - 1) === 61) end--;
  return (end * 3) >> 2;
}

/** Pure-JS base64 decoder matching RFC 4648 without `atob` or `Buffer`. */
export function decodeBase64Pure(b64: string): Uint8Array {
  const lut = getB64Lut();
  let len = b64.length;
  while (len > 0 && b64.charCodeAt(len - 1) === 61) len--;
  const outLen = (len * 3) >> 2;
  const out = new Uint8Array(outLen);
  let outPos = 0;
  let bits = 0;
  let bitCount = 0;
  for (let i = 0; i < len; i++) {
    const code = b64.charCodeAt(i);
    const val = code < 128 ? (lut[code] ?? -1) : -1;
    if (val < 0) continue;
    bits = (bits << 6) | val;
    bitCount += 6;
    if (bitCount >= 8) {
      bitCount -= 8;
      out[outPos++] = (bits >>> bitCount) & 0xff;
    }
  }
  return outPos === outLen ? out : out.subarray(0, outPos);
}

/** Idle duration (ms) before dropping live atlas WASM linear memory while retaining the Module. */
export const ATLAS_WASM_IDLE_MS = 1000;

interface WasmIdleController {
  arm(): void;
  touch(): void;
  clear(): void;
}

/** Lightweight dirty-flag idle timer controller (`0 Date.now()`, `.unref?.()`, Node & browser safe). */
export function createWasmIdleController(onIdle: () => void, idleMs: number): WasmIdleController {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let touched = false;

  const clear = (): void => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    touched = false;
  };

  const arm = (): void => {
    if (typeof setTimeout !== 'function') return;
    touched = false;
    const next = setTimeout(() => {
      timer = null;
      if (touched) {
        arm();
        return;
      }
      onIdle();
    }, idleMs);
    if (typeof next === 'object' && next !== null && 'unref' in next) {
      (next as { unref?: () => void }).unref?.();
    }
    timer = next;
  };

  const touch = (): void => {
    if (timer !== null) {
      touched = true;
      return;
    }
    arm();
  };

  return { arm, touch, clear };
}

const tsOrigin: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
const tsTarget: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };

/** Overflow-safe 2D Euclidean norm matching `atlas-kernel.wat` (`0`-ULP). */
export function hypot2(a: number, b: number): number {
  const ax = Math.abs(a);
  const ay = Math.abs(b);
  const m = Math.max(ax, ay);
  if (m === 0) return 0;
  if (!Number.isFinite(m)) return m;
  const sx = ax / m;
  const sy = ay / m;
  return m * Math.sqrt(sx * sx + sy * sy);
}

/** Pure-TS arrival scan helper matching `atlas-kernel.wat` at `0`-ULP parity. */
export function scanArrivalsPureTs(
  ts0: Float64Array,
  s: Float64Array,
  u: Float64Array,
  h: Float64Array,
  sizeM: Float64Array,
  count: number,
  posTs0: number,
  posS: number,
  posU: number,
  footH: number,
  circumferenceM: number,
  maxArrivalAltM: number,
  outIndices: Int32Array,
): number {
  if (count <= 0 || !Number.isFinite(footH)) return 0;
  tsOrigin.ts0 = posTs0;
  tsOrigin.s = posS;
  tsOrigin.u = posU;
  tsOrigin.h = footH;

  let hits = 0;
  for (let i = 0; i < count; i++) {
    const rawSize = sizeM[i] as number;
    const safeSize = Number.isFinite(rawSize) && rawSize > 0 ? rawSize : 0;
    const fh = h[i] as number;
    if (!Number.isFinite(fh)) continue;
    const maxVertM = Math.min(maxArrivalAltM, Math.max(8, safeSize));
    if (!(Math.abs(footH - fh) <= maxVertM)) continue;

    const du = (u[i] as number) - posU;
    if (!(Math.abs(du) <= safeSize)) continue;
    tsTarget.ts0 = ts0[i] as number;
    tsTarget.s = s[i] as number;
    const ds = deltaPosS(tsOrigin, tsTarget, circumferenceM);
    if (!(Math.abs(ds) <= safeSize)) continue;
    if (!(hypot2(ds, du) <= rawSize)) continue;

    outIndices[hits++] = i;
  }
  return hits;
}

// Synchronous WAT/WASM runtime bridge for packages/sim/src/system-space.
// Compiles the <= 4 KiB zero-import kernel synchronously on Node, browser main thread,
// and Web Workers, while degrading gracefully to pure TS under Cloudflare `workerd`.
import type { RingSpec } from '@arcward/core';
import type { RimLaunchPort } from '../types.ts';
import { SPACE_KERNEL_WASM_B64 } from './bytes.ts';

export interface SystemSpaceWasmKernel {
  readonly byteLength: number;
  readonly memF64: Float64Array;
  updateFrame(): void;
  ringToStarStandalone(): void;
  starToRingStandalone(): void;
  nearestPortStandalone(): number;
  stepTickGuidance(isOrbital: number): void;
}

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function decodeBase64(b64: string): Uint8Array {
  if (typeof globalThis.atob === 'function') {
    const bin = globalThis.atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      out[i] = bin.charCodeAt(i);
    }
    return out;
  }
  const clean = b64.replace(/=+$/u, '');
  const bytes = new Uint8Array((clean.length * 3) >> 2);
  let p = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const a = B64_ALPHABET.indexOf(clean[i] ?? 'A');
    const b = B64_ALPHABET.indexOf(clean[i + 1] ?? 'A');
    const c = B64_ALPHABET.indexOf(clean[i + 2] ?? 'A');
    const d = B64_ALPHABET.indexOf(clean[i + 3] ?? 'A');
    const v = (a << 18) | (b << 12) | (Math.max(0, c) << 6) | Math.max(0, d);
    bytes[p++] = (v >>> 16) & 0xff;
    if (i + 2 < clean.length) bytes[p++] = (v >>> 8) & 0xff;
    if (i + 3 < clean.length) bytes[p++] = v & 0xff;
  }
  return bytes;
}

export const SYSTEM_SPACE_WASM_IDLE_MS = 1000;

let disabledForTest = false;
let cachedModule: WebAssembly.Module | null | undefined;
let cachedByteLength = 0;
let cachedKernel: SystemSpaceWasmKernel | null = null;
let uploadedRing: RingSpec | null = null;
let uploadedPorts: readonly RimLaunchPort[] | null = null;
let idleTimer: ReturnType<typeof setTimeout> | null = null;
let idleTouched = false;
const EMPTY_PORTS: readonly RimLaunchPort[] = [];

function clearIdleTimer(): void {
  if (idleTimer !== null) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
  idleTouched = false;
}

function armIdleTimer(): void {
  if (typeof setTimeout !== 'function') return;
  idleTouched = false;
  const next = setTimeout(() => {
    idleTimer = null;
    if (idleTouched) {
      armIdleTimer();
      return;
    }
    disposeSystemSpaceWasmInstance();
  }, SYSTEM_SPACE_WASM_IDLE_MS);
  if (typeof next === 'object' && next !== null && 'unref' in next) {
    (next as { unref?: () => void }).unref?.();
  }
  idleTimer = next;
}

function touchIdleTimer(): void {
  if (idleTimer !== null) {
    idleTouched = true;
    return;
  }
  armIdleTimer();
}

/** Releases the live 64 KiB WASM instance and clears sync caches while retaining the Module. */
export function disposeSystemSpaceWasmInstance(): void {
  clearIdleTimer();
  cachedKernel = null;
  uploadedRing = null;
  uploadedPorts = null;
}

/** Clears both live instance and cached compiled Module (for cold-boot tests). */
export function resetSystemSpaceWasmCacheForTest(): void {
  disposeSystemSpaceWasmInstance();
  cachedModule = undefined;
  cachedByteLength = 0;
}

/** Returns current live WASM linear memory bytes (`65,536` active, `0` idle). */
export function getSystemSpaceWasmMemoryBytes(): number {
  return cachedKernel ? cachedKernel.memF64.buffer.byteLength : 0;
}

function initKernel(): SystemSpaceWasmKernel | null {
  if (cachedKernel !== null) {
    touchIdleTimer();
    return cachedKernel;
  }
  if (cachedModule === null) return null;
  try {
    if (cachedModule === undefined) {
      if (typeof WebAssembly === 'undefined' || typeof WebAssembly.Module !== 'function') {
        cachedModule = null;
        return null;
      }
      const bytes = decodeBase64(SPACE_KERNEL_WASM_B64);
      cachedByteLength = bytes.byteLength;
      cachedModule = new WebAssembly.Module(bytes as BufferSource);
    }
    const instance = new WebAssembly.Instance(cachedModule);
    const exports = instance.exports as {
      mem?: WebAssembly.Memory;
      updateFrame?: () => void;
      ringToStarStandalone?: () => void;
      starToRingStandalone?: () => void;
      nearestPortStandalone?: () => number;
      stepTickGuidance?: (isOrbital: number) => void;
    };
    if (
      !exports.mem ||
      typeof exports.updateFrame !== 'function' ||
      typeof exports.ringToStarStandalone !== 'function' ||
      typeof exports.starToRingStandalone !== 'function' ||
      typeof exports.nearestPortStandalone !== 'function' ||
      typeof exports.stepTickGuidance !== 'function'
    ) {
      cachedModule = null;
      return null;
    }
    const memF64 = new Float64Array(exports.mem.buffer);
    uploadedRing = null;
    uploadedPorts = null;
    cachedKernel = {
      byteLength: cachedByteLength,
      memF64,
      updateFrame: exports.updateFrame,
      ringToStarStandalone: exports.ringToStarStandalone,
      starToRingStandalone: exports.starToRingStandalone,
      nearestPortStandalone: exports.nearestPortStandalone,
      stepTickGuidance: exports.stepTickGuidance,
    };
    armIdleTimer();
    return cachedKernel;
  } catch {
    cachedModule = null;
    return null;
  }
}

/** Returns the active synchronous WASM system-space kernel, or `null` when unavailable/disabled. */
export function getSystemSpaceWasmKernel(): SystemSpaceWasmKernel | null {
  if (disabledForTest) return null;
  return initKernel();
}

/** Toggles WASM execution in tests so pure-TS fallbacks and parity benchmarks remain covered. */
export function setSystemSpaceWasmDisabledForTest(disabled: boolean): void {
  disabledForTest = disabled;
}

/** Returns true when synchronous WAT/WASM system-space acceleration is enabled and loaded. */
export function isSystemSpaceWasmActive(): boolean {
  return getSystemSpaceWasmKernel() !== null;
}

/**
 * Syncs static `RingSpec` scalars (`f64[0..11]`, `f64[14]`) and up to 16 `RimLaunchPort` rows
 * (`f64[96..223]`) into WASM linear memory only when `ring` or `ports` identity changes.
 */
export function syncSystemSpaceRingAndPorts(
  kernel: SystemSpaceWasmKernel,
  ring: RingSpec,
  ports: readonly RimLaunchPort[],
  clockTimeS: number,
): void {
  const f = kernel.memF64;
  if (uploadedRing !== ring || uploadedPorts !== ports) {
    uploadedRing = ring;
    uploadedPorts = ports;

    f[0] = Number.isFinite(ring.radiusM) && ring.radiusM > 0 ? ring.radiusM : 1;
    f[1] =
      Number.isFinite(ring.circumferenceM) && ring.circumferenceM > 0 ? ring.circumferenceM : 1;
    f[2] = Number.isFinite(ring.widthM) && ring.widthM > 0 ? ring.widthM : 1;
    f[3] = Number.isFinite(ring.spinMps) ? ring.spinMps : 0;
    f[4] = Number.isFinite(ring.rotationS) && ring.rotationS > 0 ? ring.rotationS : 1;
    const starLum = ring.star?.luminositySun;
    f[5] = Number.isFinite(starLum) && (starLum as number) > 0 ? (starLum as number) : 1;
    const light = ring.light;
    if (light?.kind === 'squares' && light.plates) {
      f[6] = 0;
      f[7] = 0;
      f[8] = 0;
      const p = light.plates;
      f[10] = Number.isFinite(p.periodS) && p.periodS > 0 ? p.periodS : 1;
      f[11] = Number.isFinite(p.phase) ? p.phase : 0;
    } else if (light?.kind === 'orbital' && light.orbit) {
      f[6] = 1;
      f[7] = Number.isFinite(light.orbit.phase) ? light.orbit.phase : 0;
      f[8] = Number.isFinite(light.orbit.tiltRad) ? light.orbit.tiltRad : 0;
      f[10] = 1;
      f[11] = 0;
    } else if (light?.kind === 'artificial' && light.artificial) {
      f[6] = 2;
      f[7] = Number.isFinite(light.artificial.phase) ? light.artificial.phase : 0;
      f[8] = 0.25;
      f[10] = 1;
      f[11] = 0;
    } else {
      f[6] = 0;
      f[7] = 0;
      f[8] = 0;
      f[10] = 1;
      f[11] = 0;
    }
    const angRad = ring.star?.angularRadiusRad;
    f[9] = Number.isFinite(angRad) ? (angRad as number) : 0.00465;

    const count = Math.min(16, ports.length);
    f[14] = count;
    for (let i = 0; i < count; i++) {
      const port = ports[i];
      if (!port) continue;
      const base = 96 + (i << 3);
      f[base] = Number.isFinite(port.pos.ts0) ? port.pos.ts0 : 0;
      f[base + 1] = Number.isFinite(port.pos.s) ? port.pos.s : 0;
      f[base + 2] = Number.isFinite(port.pos.u) ? port.pos.u : 0;
      f[base + 3] = Number.isFinite(port.pos.h) ? port.pos.h : 0;
      f[base + 4] = Number.isFinite(port.dockPos.ts0) ? port.dockPos.ts0 : 0;
      f[base + 5] = Number.isFinite(port.dockPos.s) ? port.dockPos.s : 0;
      f[base + 6] = Number.isFinite(port.dockPos.u) ? port.dockPos.u : 0;
      f[base + 7] = Number.isFinite(port.dockPos.h) ? port.dockPos.h : 0;
    }
  }
  f[12] = Number.isFinite(clockTimeS) ? clockTimeS : 0;
}

/** Ensures static `RingSpec` scalars & computed `RingStarFrame` at `f64[64..82]` match `(ring, clockTimeS)`. */
export function ensureRingStarFrameInWasm(
  kernel: SystemSpaceWasmKernel,
  ring: RingSpec,
  clockTimeS: number,
  ports: readonly RimLaunchPort[] = EMPTY_PORTS,
): void {
  syncSystemSpaceRingAndPorts(kernel, ring, ports, clockTimeS);
  kernel.updateFrame();
}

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

let disabledForTest = false;
let initAttempted = false;
let cachedKernel: SystemSpaceWasmKernel | null = null;
let uploadedRing: RingSpec | null = null;
let uploadedPorts: readonly RimLaunchPort[] | null = null;
const EMPTY_PORTS: readonly RimLaunchPort[] = [];

function initKernel(): SystemSpaceWasmKernel | null {
  if (initAttempted) return cachedKernel;
  initAttempted = true;
  try {
    if (typeof WebAssembly === 'undefined' || typeof WebAssembly.Module !== 'function') {
      return null;
    }
    const bytes = decodeBase64(SPACE_KERNEL_WASM_B64);
    const mod = new WebAssembly.Module(bytes as BufferSource);
    const instance = new WebAssembly.Instance(mod);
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
      return null;
    }
    const memF64 = new Float64Array(exports.mem.buffer);
    cachedKernel = {
      byteLength: bytes.byteLength,
      memF64,
      updateFrame: exports.updateFrame,
      ringToStarStandalone: exports.ringToStarStandalone,
      starToRingStandalone: exports.starToRingStandalone,
      nearestPortStandalone: exports.nearestPortStandalone,
      stepTickGuidance: exports.stepTickGuidance,
    };
    return cachedKernel;
  } catch {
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

    f[0] = ring.radiusM;
    f[1] = ring.circumferenceM > 0 ? ring.circumferenceM : 1;
    f[2] = ring.widthM;
    f[3] = ring.spinMps;
    f[4] = Number.isFinite(ring.rotationS) && ring.rotationS > 0 ? ring.rotationS : 1;
    f[5] =
      Number.isFinite(ring.star.luminositySun) && ring.star.luminositySun > 0
        ? ring.star.luminositySun
        : 1;
    if (ring.light.kind === 'squares') {
      f[6] = 0;
      f[7] = 0;
      f[8] = 0;
      const p = ring.light.plates;
      f[10] = Number.isFinite(p.periodS) && p.periodS > 0 ? p.periodS : 1;
      f[11] = p.phase;
    } else if (ring.light.kind === 'orbital') {
      f[6] = 1;
      f[7] = ring.light.orbit.phase;
      f[8] = ring.light.orbit.tiltRad;
      f[10] = 1;
      f[11] = 0;
    } else {
      f[6] = 2;
      f[7] = ring.light.artificial.phase;
      f[8] = 0.25;
      f[10] = 1;
      f[11] = 0;
    }
    f[9] = Number.isFinite(ring.star.angularRadiusRad) ? ring.star.angularRadiusRad : 0.00465;

    const count = Math.min(16, ports.length);
    f[14] = count;
    for (let i = 0; i < count; i++) {
      const port = ports[i];
      if (!port) continue;
      const base = 96 + (i << 3);
      f[base] = port.pos.ts0;
      f[base + 1] = port.pos.s;
      f[base + 2] = Number.isFinite(port.pos.u) ? port.pos.u : 0;
      f[base + 3] = port.pos.h;
      f[base + 4] = port.dockPos.ts0;
      f[base + 5] = port.dockPos.s;
      f[base + 6] = Number.isFinite(port.dockPos.u) ? port.dockPos.u : 0;
      f[base + 7] = port.dockPos.h;
    }
  }
  f[12] = clockTimeS;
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

// Synchronous WAT/WASM runtime bridge & pure-TS fallback for `@arcward/render`
// upper-atmosphere meteor shower packing (`packages/render/src/meteor-shower`).
//
// `meteors-kernel.wasm` is <= 4,096 B with zero external imports and static 1-page (64 KiB)
// linear memory so `new WebAssembly.Module(bytes)` compiles synchronously in browsers, workers,
// and Node, while degrading cleanly to pure TS when WebAssembly is unavailable.
import { deltaPosS } from '@arcward/core';
import { METEORS_KERNEL_WASM_B64 } from './bytes.ts';

export const METEORS_WASM_MAX_CHUNK = 512;
const METEOR_MAX_STREAKS = 16;
const METEOR_NODE_FLOATS = 12;
const METEOR_UNIFORM_FLOATS = 12;
const METEOR_STORAGE_FLOATS = METEOR_MAX_STREAKS * METEOR_NODE_FLOATS;
const METEOR_MAX_RANGE_SQ = 240_000 * 240_000;

export interface MeteorsKernelExports {
  readonly mem: WebAssembly.Memory;
  packMeteorsChunk(
    inCount: number,
    curCount: number,
    viewTs0: number,
    viewS: number,
    viewU: number,
    circM: number,
    twilightFade: number,
  ): number;
  writeMeteorUniforms(
    count: number,
    twilightFade: number,
    timeS: number,
    reducedMotion: number,
  ): number;
  packMeteorsSinglePass(
    inCount: number,
    viewTs0: number,
    viewS: number,
    viewU: number,
    circM: number,
    twilightFade: number,
    timeS: number,
    reducedMotion: number,
  ): number;
}

export interface MeteorsWasmRuntime {
  readonly byteLength: number;
  readonly exports: MeteorsKernelExports;
  readonly outUniforms: Float32Array;
  readonly outStorage: Float32Array;
  readonly inTs0: Float64Array;
  readonly inS: Float64Array;
  readonly inU: Float64Array;
  readonly inH: Float64Array;
  readonly inDirS: Float64Array;
  readonly inDirU: Float64Array;
  readonly inDirH: Float64Array;
  readonly inLen: Float64Array;
  readonly inWidth: Float64Array;
  readonly inDrop: Float64Array;
  readonly inIntensity: Float64Array;
  readonly inPhase: Float64Array;
  readonly inPalette: Uint8Array;
}

export interface MeteorSoaInput {
  readonly count: number;
  readonly ts0: Float64Array;
  readonly s: Float64Array;
  readonly u: Float64Array;
  readonly h: Float64Array;
  readonly dirS: Float64Array;
  readonly dirU: Float64Array;
  readonly dirH: Float64Array;
  readonly lengthM: Float64Array;
  readonly widthM: Float64Array;
  readonly dropM: Float64Array;
  readonly intensity: Float64Array;
  readonly phaseSeed: Float64Array;
  readonly paletteId: Uint8Array;
}

const B64_LUT = /* @__PURE__ */ (() => {
  const lut = new Int16Array(128).fill(-1);
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < chars.length; i++) {
    lut[chars.charCodeAt(i)] = i;
  }
  return lut;
})();

/** Pure-JS `atob`-free base64 decoder safe in workers, Node, and DOM-less runtimes. */
export function decodeMeteorsWasmB64(b64: string): Uint8Array<ArrayBuffer> {
  const clean = b64.replace(/=+$/u, '');
  const bytes = new Uint8Array(new ArrayBuffer((clean.length * 3) >> 2));
  let p = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const a = B64_LUT[clean.charCodeAt(i)] ?? 0;
    const b = B64_LUT[clean.charCodeAt(i + 1)] ?? 0;
    const c = i + 2 < clean.length ? (B64_LUT[clean.charCodeAt(i + 2)] ?? 0) : 0;
    const d = i + 3 < clean.length ? (B64_LUT[clean.charCodeAt(i + 3)] ?? 0) : 0;
    const v = (a << 18) | (b << 12) | (c << 6) | d;
    bytes[p++] = (v >>> 16) & 0xff;
    if (i + 2 < clean.length) bytes[p++] = (v >>> 8) & 0xff;
    if (i + 3 < clean.length) bytes[p++] = v & 0xff;
  }
  return bytes;
}

let cachedRuntime: MeteorsWasmRuntime | null | undefined;
let forceTsFallback = false;

export function setForceMeteorsTsFallback(fallback: boolean): void {
  forceTsFallback = Boolean(fallback);
}

export function isMeteorsWasmActive(): boolean {
  return getMeteorsWasmRuntime() !== null;
}

export function getMeteorsWasmRuntime(): MeteorsWasmRuntime | null {
  if (forceTsFallback) return null;
  if (cachedRuntime !== undefined) return cachedRuntime;
  if (
    typeof WebAssembly !== 'object' ||
    WebAssembly === null ||
    typeof WebAssembly.Module !== 'function'
  ) {
    cachedRuntime = null;
    return null;
  }
  try {
    const bytes = decodeMeteorsWasmB64(METEORS_KERNEL_WASM_B64);
    const mod = new WebAssembly.Module(bytes);
    const inst = new WebAssembly.Instance(mod);
    const exports = inst.exports as unknown as MeteorsKernelExports;
    const buf = exports.mem.buffer;
    cachedRuntime = {
      byteLength: bytes.byteLength,
      exports,
      outUniforms: new Float32Array(buf, 0, METEOR_UNIFORM_FLOATS),
      outStorage: new Float32Array(buf, 64, METEOR_STORAGE_FLOATS),
      inTs0: new Float64Array(buf, 1024, METEORS_WASM_MAX_CHUNK),
      inS: new Float64Array(buf, 5120, METEORS_WASM_MAX_CHUNK),
      inU: new Float64Array(buf, 9216, METEORS_WASM_MAX_CHUNK),
      inH: new Float64Array(buf, 13312, METEORS_WASM_MAX_CHUNK),
      inDirS: new Float64Array(buf, 17408, METEORS_WASM_MAX_CHUNK),
      inDirU: new Float64Array(buf, 21504, METEORS_WASM_MAX_CHUNK),
      inDirH: new Float64Array(buf, 25600, METEORS_WASM_MAX_CHUNK),
      inLen: new Float64Array(buf, 29696, METEORS_WASM_MAX_CHUNK),
      inWidth: new Float64Array(buf, 33792, METEORS_WASM_MAX_CHUNK),
      inDrop: new Float64Array(buf, 37888, METEORS_WASM_MAX_CHUNK),
      inIntensity: new Float64Array(buf, 41984, METEORS_WASM_MAX_CHUNK),
      inPhase: new Float64Array(buf, 46080, METEORS_WASM_MAX_CHUNK),
      inPalette: new Uint8Array(buf, 50176, METEORS_WASM_MAX_CHUNK),
    };
    return cachedRuntime;
  } catch {
    cachedRuntime = null;
    return null;
  }
}

function clampFinite(value: number, lo: number, hi: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  const clamped = Math.min(Math.max(value, lo), hi);
  return clamped === 0 ? 0 : clamped;
}

const tmpViewPos = { ts0: 0, s: 0, u: 0, h: 0 };
const tmpNodePos = { ts0: 0, s: 0, u: 0, h: 0 };

/** Pure-TS reference for SOA meteor filtering & packing (automatic fallback). */
export function packMeteorShowerSoaTs(
  uniforms: Float32Array,
  storage: Float32Array,
  soa: MeteorSoaInput,
  viewTs0: number,
  viewS: number,
  viewU: number,
  circM: number,
  twilightFade: number,
  timeS: number,
  reducedMotion: boolean,
): number {
  tmpViewPos.ts0 = viewTs0;
  tmpViewPos.s = viewS;
  tmpViewPos.u = viewU;
  let count = 0;
  for (let i = 0; i < soa.count && count < METEOR_MAX_STREAKS; i++) {
    const ts0 = soa.ts0[i] ?? Number.NaN;
    const s = soa.s[i] ?? Number.NaN;
    const u = soa.u[i] ?? Number.NaN;
    const h = soa.h[i] ?? Number.NaN;
    if (
      !Number.isFinite(ts0) ||
      !Number.isFinite(s) ||
      !Number.isFinite(u) ||
      !Number.isFinite(h)
    ) {
      continue;
    }
    const inten = clampFinite(soa.intensity[i] ?? 0, 0, 2, 0) * twilightFade;
    if (inten <= 0.02) continue;
    const lenM = clampFinite(soa.lengthM[i] ?? 0, 0, 45_000, 0);
    if (lenM <= 1) continue;
    const rawDx = soa.dirS[i] ?? 0;
    const rawDy = soa.dirU[i] ?? 0;
    const rawDz = soa.dirH[i] ?? 0;
    const dx = Number.isFinite(rawDx) ? rawDx : 0;
    const dy = Number.isFinite(rawDy) ? rawDy : 0;
    const dz = Number.isFinite(rawDz) ? rawDz : 0;
    const len2 = dx * dx + dy * dy + dz * dz;
    if (!Number.isFinite(len2) || len2 <= 1e-8) continue;

    tmpNodePos.ts0 = ts0;
    tmpNodePos.s = s;
    tmpNodePos.u = u;
    tmpNodePos.h = h;
    const ds = deltaPosS(tmpViewPos, tmpNodePos, circM);
    const du = u - viewU;
    if (!Number.isFinite(ds) || !Number.isFinite(du)) continue;
    if (ds * ds + du * du > METEOR_MAX_RANGE_SQ) continue;

    const invLen = 1 / Math.sqrt(len2);
    const off = count * METEOR_NODE_FLOATS;
    storage[off] = ds;
    storage[off + 1] = du;
    storage[off + 2] = h;
    storage[off + 3] = clampFinite(soa.widthM[i] ?? 0, 1.5, 160, 26);
    storage[off + 4] = dx * invLen * lenM;
    storage[off + 5] = dy * invLen * lenM;
    storage[off + 6] = dz * invLen * lenM;
    storage[off + 7] = inten;
    storage[off + 8] = soa.paletteId[i] ?? 0;
    storage[off + 9] = clampFinite(soa.dropM[i] ?? 0, 0, 4_000, 320);
    storage[off + 10] = clampFinite(soa.phaseSeed[i] ?? 0, -100, 100, 0);
    storage[off + 11] = 1;
    count++;
  }
  if (count <= 0) {
    uniforms.fill(0);
    return 0;
  }
  uniforms[0] = count;
  uniforms[1] = Number.isFinite(timeS) ? timeS : 0;
  uniforms[2] = reducedMotion ? 1 : 0;
  uniforms[3] = reducedMotion ? 0 : 0.25;
  uniforms[4] = 1.0;
  uniforms[5] = 0.98;
  uniforms[6] = 0.96;
  uniforms[7] = 6;
  uniforms[8] = twilightFade;
  uniforms[9] = 1.0;
  uniforms[10] = 0;
  uniforms[11] = 0;
  return count;
}

/**
 * Zero-allocation SOA meteor filtering, seam wrapping, normalization & GPU buffer packing
 * via `meteors-kernel.wasm`, with automatic pure-TS fallback.
 */
export function packMeteorShowerSoa(
  uniforms: Float32Array,
  storage: Float32Array,
  soa: MeteorSoaInput,
  viewTs0: number,
  viewS: number,
  viewU: number,
  circM: number,
  twilightFade: number,
  timeS: number,
  reducedMotion: boolean,
): number {
  const rt = getMeteorsWasmRuntime();
  if (!rt) {
    return packMeteorShowerSoaTs(
      uniforms,
      storage,
      soa,
      viewTs0,
      viewS,
      viewU,
      circM,
      twilightFade,
      timeS,
      reducedMotion,
    );
  }
  const total = Math.max(0, soa.count | 0);
  if (total === 0) {
    uniforms.fill(0);
    return 0;
  }
  let curCount = 0;
  for (
    let offset = 0;
    offset < total && curCount < METEOR_MAX_STREAKS;
    offset += METEORS_WASM_MAX_CHUNK
  ) {
    const len = Math.min(METEORS_WASM_MAX_CHUNK, total - offset);
    if (offset === 0 && len === soa.ts0.length) {
      rt.inTs0.set(soa.ts0);
      rt.inS.set(soa.s);
      rt.inU.set(soa.u);
      rt.inH.set(soa.h);
      rt.inDirS.set(soa.dirS);
      rt.inDirU.set(soa.dirU);
      rt.inDirH.set(soa.dirH);
      rt.inLen.set(soa.lengthM);
      rt.inWidth.set(soa.widthM);
      rt.inDrop.set(soa.dropM);
      rt.inIntensity.set(soa.intensity);
      rt.inPhase.set(soa.phaseSeed);
      rt.inPalette.set(soa.paletteId);
    } else {
      const end = offset + len;
      rt.inTs0.set(soa.ts0.subarray(offset, end));
      rt.inS.set(soa.s.subarray(offset, end));
      rt.inU.set(soa.u.subarray(offset, end));
      rt.inH.set(soa.h.subarray(offset, end));
      rt.inDirS.set(soa.dirS.subarray(offset, end));
      rt.inDirU.set(soa.dirU.subarray(offset, end));
      rt.inDirH.set(soa.dirH.subarray(offset, end));
      rt.inLen.set(soa.lengthM.subarray(offset, end));
      rt.inWidth.set(soa.widthM.subarray(offset, end));
      rt.inDrop.set(soa.dropM.subarray(offset, end));
      rt.inIntensity.set(soa.intensity.subarray(offset, end));
      rt.inPhase.set(soa.phaseSeed.subarray(offset, end));
      rt.inPalette.set(soa.paletteId.subarray(offset, end));
    }
    curCount = rt.exports.packMeteorsChunk(
      len,
      curCount,
      viewTs0,
      viewS,
      viewU,
      circM,
      twilightFade,
    );
  }
  if (curCount <= 0) {
    uniforms.fill(0);
    return 0;
  }
  rt.exports.writeMeteorUniforms(curCount, twilightFade, timeS, reducedMotion ? 1 : 0);
  if (uniforms.length >= METEOR_UNIFORM_FLOATS) {
    uniforms.set(rt.outUniforms);
  } else {
    for (let i = 0; i < uniforms.length; i++) uniforms[i] = rt.outUniforms[i] as number;
  }
  const copyFloats = Math.min(curCount * METEOR_NODE_FLOATS, storage.length);
  if (copyFloats === METEOR_STORAGE_FLOATS && storage.length >= METEOR_STORAGE_FLOATS) {
    storage.set(rt.outStorage);
  } else {
    const src = rt.outStorage;
    for (let i = 0; i < copyFloats; i++) storage[i] = src[i] as number;
  }
  return curCount;
}

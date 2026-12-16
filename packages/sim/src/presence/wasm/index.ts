// Lazy synchronous WebAssembly runtime and TypeScript parity fallback for `@arcward/sim`
// spatial presence angular offsets, chord distance, and arch partition kernels (#1544).
//
// `presence-kernel.wasm` is < 4,096 B with zero external imports so
// `new WebAssembly.Module` compiles synchronously on main threads, Workers, and Node.
// Environments that disallow runtime Wasm compilation (e.g. `workerd`) fall back cleanly to TS.
import { floorMod } from '@arcward/core';
import { SIM_PRESENCE_KERNEL_WASM_B64 } from './bytes.ts';

const TWO_PI = Math.PI * 2;
const SCRATCH_BASE = 64;
const FLAG_OVERHEAD_ARCH = 1;

interface PresenceWasmExports {
  readonly mem: WebAssembly.Memory;
  batchOffsetsAndChords(
    n: number,
    twoR: number,
    halfW: number,
    viewerSNorm: number,
    viewerUM: number,
    sNormPtr: number,
    uNormPtr: number,
    outPhiPtr: number,
    outChordPtr: number,
  ): void;
  projectAndPartitionGroups(
    groupCount: number,
    twoR: number,
    halfW: number,
    viewerSNorm: number,
    viewerUM: number,
    archMinPhiRad: number,
    regionalMaxM: number,
    onlyArch: number,
    onlyRegional: number,
    sNormPtr: number,
    uNormPtr: number,
    flagsPtr: number,
    phiPtr: number,
    chordPtr: number,
    archArrPtr: number,
    combArrPtr: number,
    outCountsPtr: number,
  ): void;
}

interface PresenceWasmRuntime {
  readonly exports: PresenceWasmExports;
  buf: ArrayBuffer;
  u8: Uint8Array;
  i32: Int32Array;
  f64: Float64Array;
}

export const PRESENCE_WASM_IDLE_MS = 1000;

let forceTsFallback = false;
let cachedModule: WebAssembly.Module | null | undefined;
let cachedRuntime: PresenceWasmRuntime | null = null;
let idleTimer: ReturnType<typeof setTimeout> | null = null;
let idleTouched = false;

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
    disposePresenceWasmInstance();
  }, PRESENCE_WASM_IDLE_MS);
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

/** Releases the live presence WASM instance (up to 16 MiB -> 0 B idle) while retaining the compiled Module. */
export function disposePresenceWasmInstance(): void {
  clearIdleTimer();
  cachedRuntime = null;
}

/** Returns current live WASM linear memory bytes held by presence (`0` when idle or TS fallback). */
export function getPresenceWasmMemoryBytes(): number {
  return cachedRuntime ? cachedRuntime.exports.mem.buffer.byteLength : 0;
}

/** Clears both live instance and cached compiled Module (for cold-boot tests). */
export function resetPresenceWasmCacheForTest(): void {
  disposePresenceWasmInstance();
  cachedModule = undefined;
}

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function getRuntime(): PresenceWasmRuntime | null {
  if (forceTsFallback) return null;
  if (cachedRuntime) {
    touchIdleTimer();
    return cachedRuntime;
  }
  if (cachedModule === null) return null;
  if (typeof WebAssembly === 'undefined' || typeof WebAssembly.Module !== 'function') {
    cachedModule = null;
    return null;
  }
  try {
    if (cachedModule === undefined) {
      const bytes = decodeBase64(SIM_PRESENCE_KERNEL_WASM_B64);
      cachedModule = new WebAssembly.Module(bytes);
    }
    const instance = new WebAssembly.Instance(cachedModule);
    const exports = instance.exports as unknown as PresenceWasmExports;
    const buf = exports.mem.buffer;
    cachedRuntime = {
      exports,
      buf,
      u8: new Uint8Array(buf),
      i32: new Int32Array(buf),
      f64: new Float64Array(buf),
    };
    armIdleTimer();
    return cachedRuntime;
  } catch {
    cachedModule = null;
    cachedRuntime = null;
    return null;
  }
}

function refreshViews(rt: PresenceWasmRuntime): void {
  const curBuf = rt.exports.mem.buffer;
  if (curBuf !== rt.buf) {
    rt.buf = curBuf;
    rt.u8 = new Uint8Array(curBuf);
    rt.i32 = new Int32Array(curBuf);
    rt.f64 = new Float64Array(curBuf);
  }
}

function ensureBytes(rt: PresenceWasmRuntime, totalBytes: number): void {
  refreshViews(rt);
  if (totalBytes <= rt.buf.byteLength) return;
  const pages = Math.ceil((totalBytes - rt.buf.byteLength) / 65_536);
  rt.exports.mem.grow(pages);
  refreshViews(rt);
}

function align8(n: number): number {
  return (n + 7) & ~7;
}

function fastHypotTs(a: number, b: number): number {
  const ax = Math.abs(a);
  const ay = Math.abs(b);
  const max = Math.max(ax, ay);
  if (max === 0) return 0;
  if (max > 1e-150 && max < 1e150) {
    return Math.sqrt(a * a + b * b);
  }
  return Math.hypot(a, b);
}

/** Forces pure-TypeScript fallback execution in tests to verify `workerd` compatibility parity. */
export function setPresenceWasmFallbackForTest(disabled: boolean): void {
  forceTsFallback = Boolean(disabled);
}

/** True when the synchronous Wasm presence kernel compiled and is active. */
export function isPresenceWasmActive(): boolean {
  return getRuntime() !== null;
}

/** Pure-TypeScript exact reference for `batchOffsetsAndChords`. */
export function batchOffsetsAndChordsTs(
  n: number,
  twoR: number,
  halfW: number,
  viewerSNorm: number,
  viewerUM: number,
  sNorms: Float64Array,
  uNorms: Float64Array,
  outPhiRad: Float64Array,
  outChordM: Float64Array,
): boolean {
  for (let i = 0; i < n; i++) {
    const rawS = sNorms[i] ?? 0;
    const sn = rawS >= 0 && rawS < 1 ? rawS : floorMod(rawS, 1);
    let dSN = sn - viewerSNorm;
    if (dSN <= -0.5) dSN += 1;
    else if (dSN > 0.5) dSN -= 1;
    let phi = dSN * TWO_PI;
    if (phi <= -Math.PI) phi += TWO_PI;
    const uClamped = Math.min(1, Math.max(-1, uNorms[i] ?? 0));
    const du = uClamped * halfW - viewerUM;
    const arc = twoR * Math.sin(Math.abs(phi) * 0.5);
    outPhiRad[i] = phi === 0 ? 0 : phi;
    outChordM[i] = fastHypotTs(arc, du);
  }
  return false;
}

/**
 * Evaluates N normalized ring-coordinate angular offsets and 3D chord distances in one WASM
 * pass (or exact `workerd` TypeScript fallback). Returns `true` when WASM executed.
 */
export function batchOffsetsAndChordsWasm(
  n: number,
  twoR: number,
  halfW: number,
  viewerSNorm: number,
  viewerUM: number,
  sNorms: Float64Array,
  uNorms: Float64Array,
  outPhiRad: Float64Array,
  outChordM: Float64Array,
): boolean {
  if (
    !Number.isSafeInteger(n) ||
    n <= 0 ||
    !(sNorms instanceof Float64Array) ||
    !(uNorms instanceof Float64Array) ||
    !(outPhiRad instanceof Float64Array) ||
    !(outChordM instanceof Float64Array) ||
    n > sNorms.length ||
    n > uNorms.length ||
    n > outPhiRad.length ||
    n > outChordM.length
  ) {
    return false;
  }
  const rt = getRuntime();
  if (!rt) {
    return batchOffsetsAndChordsTs(
      n,
      twoR,
      halfW,
      viewerSNorm,
      viewerUM,
      sNorms,
      uNorms,
      outPhiRad,
      outChordM,
    );
  }

  const sNormPtr = align8(SCRATCH_BASE);
  const uNormPtr = align8(sNormPtr + n * 8);
  const outPhiPtr = align8(uNormPtr + n * 8);
  const outChordPtr = align8(outPhiPtr + n * 8);
  const totalBytes = outChordPtr + n * 8;

  try {
    ensureBytes(rt, totalBytes);
    rt.f64.set(n === sNorms.length ? sNorms : sNorms.subarray(0, n), sNormPtr >>> 3);
    rt.f64.set(n === uNorms.length ? uNorms : uNorms.subarray(0, n), uNormPtr >>> 3);

    rt.exports.batchOffsetsAndChords(
      n,
      twoR,
      halfW,
      viewerSNorm,
      viewerUM,
      sNormPtr,
      uNormPtr,
      outPhiPtr,
      outChordPtr,
    );

    refreshViews(rt);
    outPhiRad.set(rt.f64.subarray(outPhiPtr >>> 3, (outPhiPtr >>> 3) + n));
    outChordM.set(rt.f64.subarray(outChordPtr >>> 3, (outChordPtr >>> 3) + n));
    return true;
  } catch {
    return batchOffsetsAndChordsTs(
      n,
      twoR,
      halfW,
      viewerSNorm,
      viewerUM,
      sNorms,
      uNorms,
      outPhiRad,
      outChordM,
    );
  }
}

export interface PresenceProjectionResult {
  readonly archCount: number;
  readonly nearCount: number;
  readonly usedWasm: boolean;
}

/** Pure-TypeScript exact reference for `projectAndPartitionGroups`. */
export function projectAndPartitionGroupsTs(
  groupCount: number,
  twoR: number,
  halfW: number,
  viewerSNorm: number,
  viewerUM: number,
  archMinPhiRad: number,
  regionalMaxM: number,
  onlyArch: boolean,
  onlyRegional: boolean,
  sNorms: Float64Array,
  uNorms: Float64Array,
  flags: Uint8Array,
  phis: Float64Array,
  chords: Float64Array,
  archArr: Int32Array,
  combArr: Int32Array,
): PresenceProjectionResult {
  let archCount = 0;
  let nearCount = 0;
  for (let idx = 0; idx < groupCount; idx++) {
    const f = flags[idx] ?? 0;
    let phiRad: number;
    let du: number;
    if ((f & 4) !== 0) {
      phiRad = phis[idx] ?? 0;
      du = chords[idx] ?? 0;
    } else {
      let dSNorm = (sNorms[idx] ?? 0) - viewerSNorm;
      if (dSNorm <= -0.5) dSNorm += 1;
      else if (dSNorm > 0.5) dSNorm -= 1;
      phiRad = dSNorm * TWO_PI;
      if (phiRad <= -Math.PI) phiRad += TWO_PI;
      du = (uNorms[idx] ?? 0) * halfW - viewerUM;
    }
    const absPhi = phiRad >= 0 ? phiRad : -phiRad;
    const arc = twoR * Math.sin(absPhi * 0.5);
    const chord = fastHypotTs(arc, du);
    if (!Number.isFinite(chord)) continue;

    phis[idx] = phiRad;
    chords[idx] = chord;
    const isArch = absPhi >= archMinPhiRad;
    flags[idx] = (f & 3) | (isArch ? FLAG_OVERHEAD_ARCH : 0);

    if (onlyArch && !isArch) continue;
    if (onlyRegional && chord > regionalMaxM) continue;
    if (isArch) archArr[archCount++] = idx;
    else combArr[nearCount++] = idx;
  }
  return { archCount, nearCount, usedWasm: false };
}

/**
 * Projects `groupCount` spatial positions in WASM, flags overhead arches, filters by
 * `onlyArch`/`onlyRegional`, and partitions into `archArr` and `combArr` (`workerd` TS fallback).
 */
export function projectAndPartitionGroupsWasm(
  groupCount: number,
  twoR: number,
  halfW: number,
  viewerSNorm: number,
  viewerUM: number,
  archMinPhiRad: number,
  regionalMaxM: number,
  onlyArch: boolean,
  onlyRegional: boolean,
  sNorms: Float64Array,
  uNorms: Float64Array,
  flags: Uint8Array,
  phis: Float64Array,
  chords: Float64Array,
  archArr: Int32Array,
  combArr: Int32Array,
  hasExactPos = true,
): PresenceProjectionResult {
  if (
    !Number.isSafeInteger(groupCount) ||
    groupCount <= 0 ||
    !(sNorms instanceof Float64Array) ||
    !(uNorms instanceof Float64Array) ||
    !(flags instanceof Uint8Array) ||
    !(phis instanceof Float64Array) ||
    !(chords instanceof Float64Array) ||
    !(archArr instanceof Int32Array) ||
    !(combArr instanceof Int32Array) ||
    groupCount > sNorms.length ||
    groupCount > uNorms.length ||
    groupCount > flags.length ||
    groupCount > phis.length ||
    groupCount > chords.length ||
    groupCount > archArr.length ||
    groupCount > combArr.length
  ) {
    return { archCount: 0, nearCount: 0, usedWasm: false };
  }
  const rt = getRuntime();
  if (!rt) {
    return projectAndPartitionGroupsTs(
      groupCount,
      twoR,
      halfW,
      viewerSNorm,
      viewerUM,
      archMinPhiRad,
      regionalMaxM,
      onlyArch,
      onlyRegional,
      sNorms,
      uNorms,
      flags,
      phis,
      chords,
      archArr,
      combArr,
    );
  }

  const sNormPtr = align8(SCRATCH_BASE);
  const uNormPtr = align8(sNormPtr + groupCount * 8);
  const flagsPtr = align8(uNormPtr + groupCount * 8);
  const phiPtr = align8(flagsPtr + groupCount);
  const chordPtr = align8(phiPtr + groupCount * 8);
  const archArrPtr = align8(chordPtr + groupCount * 8);
  const combArrPtr = align8(archArrPtr + groupCount * 4);
  const outCountsPtr = align8(combArrPtr + groupCount * 4);
  const totalBytes = outCountsPtr + 16;

  try {
    ensureBytes(rt, totalBytes);
    rt.f64.set(
      groupCount === sNorms.length ? sNorms : sNorms.subarray(0, groupCount),
      sNormPtr >>> 3,
    );
    rt.f64.set(
      groupCount === uNorms.length ? uNorms : uNorms.subarray(0, groupCount),
      uNormPtr >>> 3,
    );
    rt.u8.set(groupCount === flags.length ? flags : flags.subarray(0, groupCount), flagsPtr);
    if (hasExactPos) {
      rt.f64.set(groupCount === phis.length ? phis : phis.subarray(0, groupCount), phiPtr >>> 3);
      rt.f64.set(
        groupCount === chords.length ? chords : chords.subarray(0, groupCount),
        chordPtr >>> 3,
      );
    }

    rt.exports.projectAndPartitionGroups(
      groupCount,
      twoR,
      halfW,
      viewerSNorm,
      viewerUM,
      archMinPhiRad,
      regionalMaxM,
      onlyArch ? 1 : 0,
      onlyRegional ? 1 : 0,
      sNormPtr,
      uNormPtr,
      flagsPtr,
      phiPtr,
      chordPtr,
      archArrPtr,
      combArrPtr,
      outCountsPtr,
    );

    refreshViews(rt);
    flags.set(rt.u8.subarray(flagsPtr, flagsPtr + groupCount));
    phis.set(rt.f64.subarray(phiPtr >>> 3, (phiPtr >>> 3) + groupCount));
    chords.set(rt.f64.subarray(chordPtr >>> 3, (chordPtr >>> 3) + groupCount));

    const countsBase = outCountsPtr >>> 2;
    const rawArchCount = rt.i32[countsBase] ?? 0;
    const rawNearCount = rt.i32[countsBase + 1] ?? 0;
    const archCount = Math.max(0, Math.min(groupCount, rawArchCount));
    const nearCount = Math.max(0, Math.min(groupCount, rawNearCount));
    if (archCount > 0) {
      archArr.set(rt.i32.subarray(archArrPtr >>> 2, (archArrPtr >>> 2) + archCount));
    }
    if (nearCount > 0) {
      combArr.set(rt.i32.subarray(combArrPtr >>> 2, (combArrPtr >>> 2) + nearCount));
    }
    return { archCount, nearCount, usedWasm: true };
  } catch {
    return projectAndPartitionGroupsTs(
      groupCount,
      twoR,
      halfW,
      viewerSNorm,
      viewerUM,
      archMinPhiRad,
      regionalMaxM,
      onlyArch,
      onlyRegional,
      sNorms,
      uNorms,
      flags,
      phis,
      chords,
      archArr,
      combArr,
    );
  }
}

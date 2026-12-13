// Synchronous <= 4,096 B (537 B) zero-import WebAssembly kernel + pure TypeScript fallback
// for Ringworld shadow-square penumbra thermal drop & terminator wind-shear field.

export const TERMINATOR_WASM_BYTES = 537;
export const TERMINATOR_WASM_B64 =
  'AGFzbQEAAAABGQNgAXwBfGAEfHx8fAF8YAh/fHx8fHx/fwADBgUAAAABAgUFAQECgAgHHQIDbWVtAgATc3RlcFRlcm1pbmF0b3JGaWVsZAAECsUDBQgAIAAgAJyhCxgARAAAAAAAAPA/RAAAAAAAAAAAIAClpAsmAQF8IAAQASEBIAEgAaJEAAAAAAAACEBEAAAAAAAAAEAgAaKhogu1AQEIfCAARHsUrkfherQ/IAOioRAAIQREAAAAAAAA4D8gAaIhBSAFIAKhIQYgBCAGoUQAAAAAAAAAQCACoqMQAiEIRAAAAAAAAPA/IAWhIQdEAAAAAAAA8D8gBCAHIAKhoUQAAAAAAAAAQCACoqMQAqEhCSAIIAmkIQpEAAAAAAAAPEBEAAAAAAAA8D9EmpmZmZmZ4T8gA6KhoiELRAAAAAAAACxAIAsgCkQAAAAAAADgP6GioAvCAQMBfwh8AX8gAEEATARADwtEAAAAAAAA8D8gALejIQlECtejcD0Kpz8hCkR7FK5H4XpkPyELQQAhCANAIAi3IAmiIAKiIAGgEAAhDCAMIAMgCiAEEAMhDSAMIAugIAMgCiAEEAMhDiAMIAuhIAMgCiAEEAMhDyAOIA+hmUQAAAAAAAAAQCALRAAAAAAAADxAoqKjIAWiIRAgCEEDdCERIAYgEWogDTkDACAHIBFqIBA5AwAgCEEBaiEIIAggAEgNAAsL';

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

const MAX_WASM_MEMORY_BYTES = 64 * 1024 * 1024;

export function decodeBase64Bytes(b64: string): Uint8Array<ArrayBuffer> {
  if (typeof b64 !== 'string' || b64.length === 0) {
    return new Uint8Array(new ArrayBuffer(0));
  }
  if (typeof globalThis.atob === 'function') {
    try {
      const bin = globalThis.atob(b64);
      const out = new Uint8Array(new ArrayBuffer(bin.length));
      for (let i = 0; i < bin.length; i += 1) {
        out[i] = bin.charCodeAt(i);
      }
      return out;
    } catch {
      // Fall through to pure-JS decoder.
    }
  }
  const clean = b64.replace(/\s+/gu, '').replace(/=+$/u, '');
  const out = new Uint8Array(new ArrayBuffer(Math.floor((clean.length * 3) / 4)));
  let idx = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const a = Math.max(0, B64_ALPHABET.indexOf(clean[i] ?? 'A'));
    const b = Math.max(0, B64_ALPHABET.indexOf(clean[i + 1] ?? 'A'));
    const c = Math.max(0, B64_ALPHABET.indexOf(clean[i + 2] ?? 'A'));
    const d = Math.max(0, B64_ALPHABET.indexOf(clean[i + 3] ?? 'A'));
    const triple = (a << 18) | (b << 12) | (c << 6) | d;
    if (idx < out.length) {
      out[idx] = (triple >> 16) & 0xff;
      idx += 1;
    }
    if (i + 2 < clean.length && idx < out.length) {
      out[idx] = (triple >> 8) & 0xff;
      idx += 1;
    }
    if (i + 3 < clean.length && idx < out.length) {
      out[idx] = triple & 0xff;
      idx += 1;
    }
  }
  return out;
}

interface TerminatorWasmExports {
  readonly mem: WebAssembly.Memory;
  stepTerminatorField(
    n: number,
    dayFrac: number,
    squareCount: number,
    duty: number,
    inertia: number,
    windScaleMps: number,
    tempPtr: number,
    shearPtr: number,
  ): void;
}

let cachedRuntime: TerminatorWasmExports | null | undefined;
let forceTsOnly = false;

export function setForceTsTerminator(force: boolean): void {
  forceTsOnly = Boolean(force);
}

function getRuntime(): TerminatorWasmExports | null {
  if (forceTsOnly) return null;
  if (cachedRuntime !== undefined) return cachedRuntime;
  if (typeof WebAssembly === 'undefined' || typeof WebAssembly.Module !== 'function') {
    cachedRuntime = null;
    return null;
  }
  try {
    const bytes = decodeBase64Bytes(TERMINATOR_WASM_B64);
    const mod = new WebAssembly.Module(bytes);
    const inst = new WebAssembly.Instance(mod);
    const ex = inst.exports as unknown as Partial<TerminatorWasmExports>;
    if (ex.mem && typeof ex.stepTerminatorField === 'function') {
      cachedRuntime = ex as TerminatorWasmExports;
      return cachedRuntime;
    }
  } catch {
    // Non-WASM or CSP-restricted hosts fall back cleanly to TypeScript.
  }
  cachedRuntime = null;
  return null;
}

export function isTerminatorWasmAvailable(): boolean {
  return getRuntime() !== null;
}

function fract(x: number): number {
  return x - Math.floor(x);
}

function clamp01(x: number): number {
  return Math.min(1.0, Math.max(0.0, x));
}

function smooth01(t: number): number {
  const c = clamp01(t);
  return c * c * (3.0 - 2.0 * c);
}

function evalTempC(uRaw: number, duty: number, penumbra: number, inertia: number): number {
  const u = fract(uRaw - 0.08 * inertia);
  const halfUmbra = 0.5 * duty;
  const dawnStart = halfUmbra - penumbra;
  const up = smooth01((u - dawnStart) / (2.0 * penumbra));
  const duskCenter = 1.0 - halfUmbra;
  const down = 1.0 - smooth01((u - (duskCenter - penumbra)) / (2.0 * penumbra));
  const illum = Math.min(up, down);
  const swing = 28.0 * (1.0 - 0.55 * inertia);
  return 14.0 + swing * (illum - 0.5);
}

function finiteParam(v: number, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

/**
 * Pure TypeScript reference kernel bit-aligned with `terminator.wat`.
 */
export function stepTerminatorFieldTs(
  n: number,
  dayFrac: number,
  squareCount: number,
  duty: number,
  inertia: number,
  windScaleMps: number,
  tempOut: Float64Array,
  shearOut: Float64Array,
): void {
  if (
    !Number.isFinite(n) ||
    n <= 0 ||
    !(tempOut instanceof Float64Array) ||
    !(shearOut instanceof Float64Array)
  ) {
    return;
  }
  const count = Math.min(Math.floor(n), tempOut.length, shearOut.length);
  if (count <= 0) return;
  const safeDay = finiteParam(dayFrac, 0);
  const safeSq = finiteParam(squareCount, 1);
  const safeDuty = finiteParam(duty, 0.5);
  const safeInertia = finiteParam(inertia, 0.35);
  const safeWind = finiteParam(windScaleMps, 0);
  const invN = 1.0 / count;
  const penumbra = 0.045;
  const eps = 0.0025;
  for (let i = 0; i < count; i += 1) {
    const u = fract(i * invN * safeSq + safeDay);
    const tC = evalTempC(u, safeDuty, penumbra, safeInertia);
    const tPlus = evalTempC(u + eps, safeDuty, penumbra, safeInertia);
    const tMinus = evalTempC(u - eps, safeDuty, penumbra, safeInertia);
    const shear = (Math.abs(tPlus - tMinus) / (2.0 * eps * 28.0)) * safeWind;
    tempOut[i] = tC;
    shearOut[i] = shear;
  }
}

/**
 * Runs the 537 B WASM `stepTerminatorField` kernel when available, growing linear
 * memory safely in `try/catch` up to its 64 MiB cap and falling back seamlessly to `stepTerminatorFieldTs`.
 */
export function stepTerminatorFieldWasm(
  n: number,
  dayFrac: number,
  squareCount: number,
  duty: number,
  inertia: number,
  windScaleMps: number,
  tempOut: Float64Array,
  shearOut: Float64Array,
): 'wasm' | 'ts' {
  if (
    !Number.isFinite(n) ||
    n <= 0 ||
    !(tempOut instanceof Float64Array) ||
    !(shearOut instanceof Float64Array)
  ) {
    return 'ts';
  }
  const count = Math.min(Math.floor(n), tempOut.length, shearOut.length);
  if (count <= 0) return 'ts';
  const safeDay = finiteParam(dayFrac, 0);
  const safeSq = finiteParam(squareCount, 1);
  const safeDuty = finiteParam(duty, 0.5);
  const safeInertia = finiteParam(inertia, 0.35);
  const safeWind = finiteParam(windScaleMps, 0);
  const rt = getRuntime();
  if (!rt) {
    stepTerminatorFieldTs(count, safeDay, safeSq, safeDuty, safeInertia, safeWind, tempOut, shearOut);
    return 'ts';
  }
  const neededBytes = count * 16;
  if (!Number.isSafeInteger(neededBytes) || neededBytes > MAX_WASM_MEMORY_BYTES) {
    stepTerminatorFieldTs(count, safeDay, safeSq, safeDuty, safeInertia, safeWind, tempOut, shearOut);
    return 'ts';
  }
  const tempPtr = 0;
  const shearPtr = count * 8;
  try {
    const curBytes = rt.mem.buffer.byteLength;
    if (neededBytes > curBytes) {
      const extraPages = Math.ceil((neededBytes - curBytes) / 65_536);
      rt.mem.grow(extraPages);
    }
    rt.stepTerminatorField(
      count,
      safeDay,
      safeSq,
      safeDuty,
      safeInertia,
      safeWind,
      tempPtr,
      shearPtr,
    );
    const view = new Float64Array(rt.mem.buffer);
    for (let i = 0; i < count; i += 1) {
      tempOut[i] = view[i] ?? 0;
      shearOut[i] = view[count + i] ?? 0;
    }
    return 'wasm';
  } catch {
    stepTerminatorFieldTs(count, safeDay, safeSq, safeDuty, safeInertia, safeWind, tempOut, shearOut);
    return 'ts';
  }
}

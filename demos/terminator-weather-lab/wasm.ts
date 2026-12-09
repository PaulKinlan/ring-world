// Synchronous <= 4,096 B (535 B) zero-import WebAssembly kernel + pure TypeScript fallback
// for Ringworld shadow-square penumbra thermal drop & terminator wind-shear field.

export const TERMINATOR_WASM_BYTES = 535;
export const TERMINATOR_WASM_B64 =
  'AGFzbQEAAAABGQNgAXwBfGAEfHx8fAF8YAh/fHx8fHx/fwADBgUAAAABAgUDAQACBx0CA21lbQIAE3N0ZXBUZXJtaW5hdG9yRmllbGQABArFAwUIACAAIACcoQsYAEQAAAAAAADwP0QAAAAAAAAAACAApaQLJgEBfCAAEAEhASABIAGiRAAAAAAAAAhARAAAAAAAAABAIAGioaILtQEBCHwgAER7FK5H4Xq0PyADoqEQACEERAAAAAAAAOA/IAGiIQUgBSACoSEGIAQgBqFEAAAAAAAAAEAgAqKjEAIhCEQAAAAAAADwPyAFoSEHRAAAAAAAAPA/IAQgByACoaFEAAAAAAAAAEAgAqKjEAKhIQkgCCAJpCEKRAAAAAAAADxARAAAAAAAAPA/RJqZmZmZmeE/IAOioaIhC0QAAAAAAAAsQCALIApEAAAAAAAA4D+hoqALwgEDAX8IfAF/IABBAEwEQA8LRAAAAAAAAPA/IAC3oyEJRArXo3A9Cqc/IQpEexSuR+F6ZD8hC0EAIQgDQCAItyAJoiACoiABoBAAIQwgDCADIAogBBADIQ0gDCALoCADIAogBBADIQ4gDCALoSADIAogBBADIQ8gDiAPoZlEAAAAAAAAAEAgC0QAAAAAAAA8QKKioyAFoiEQIAhBA3QhESAGIBFqIA05AwAgByARaiAQOQMAIAhBAWohCCAIIABIDQALCw==';

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export function decodeBase64Bytes(b64: string): Uint8Array<ArrayBuffer> {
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
  const clean = b64.replace(/=+$/u, '');
  const out = new Uint8Array(new ArrayBuffer(Math.floor((clean.length * 3) / 4)));
  let idx = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const a = B64_ALPHABET.indexOf(clean[i] ?? 'A');
    const b = B64_ALPHABET.indexOf(clean[i + 1] ?? 'A');
    const c = B64_ALPHABET.indexOf(clean[i + 2] ?? 'A');
    const d = B64_ALPHABET.indexOf(clean[i + 3] ?? 'A');
    const triple = (a << 18) | (b << 12) | ((c < 0 ? 0 : c) << 6) | (d < 0 ? 0 : d);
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
  if (n <= 0) return;
  const count = Math.min(n, tempOut.length, shearOut.length);
  const invN = 1.0 / n;
  const penumbra = 0.045;
  const eps = 0.0025;
  for (let i = 0; i < count; i += 1) {
    const u = fract(i * invN * squareCount + dayFrac);
    const tC = evalTempC(u, duty, penumbra, inertia);
    const tPlus = evalTempC(u + eps, duty, penumbra, inertia);
    const tMinus = evalTempC(u - eps, duty, penumbra, inertia);
    const shear = (Math.abs(tPlus - tMinus) / (2.0 * eps * 28.0)) * windScaleMps;
    tempOut[i] = tC;
    shearOut[i] = shear;
  }
}

/**
 * Runs the 535 B WASM `stepTerminatorField` kernel when available, growing linear
 * memory safely in `try/catch` and falling back seamlessly to `stepTerminatorFieldTs`.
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
  if (n <= 0) return 'ts';
  const count = Math.min(n, tempOut.length, shearOut.length);
  const rt = getRuntime();
  if (!rt) {
    stepTerminatorFieldTs(count, dayFrac, squareCount, duty, inertia, windScaleMps, tempOut, shearOut);
    return 'ts';
  }
  const neededBytes = count * 16;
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
      dayFrac,
      squareCount,
      duty,
      inertia,
      windScaleMps,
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
    stepTerminatorFieldTs(count, dayFrac, squareCount, duty, inertia, windScaleMps, tempOut, shearOut);
    return 'ts';
  }
}

// Lazy synchronous WebAssembly runtime for @arcward/detmath (decision 2026-12-08-detmath-webassembly).
// All four modules are strictly <= 4,096 bytes so synchronous `new WebAssembly.Module` succeeds
// on browser main threads, Web Workers, and Node without making the public API async.
// Each module's base64 decode, compilation, instantiation, and batch scratch Float64Array views
// are deferred until first use. Scalar exports use ES live bindings overwritten with the raw Wasm
// exports on first invocation so steady-state calls through module bindings pay zero wrapper cost.
import { datan as tsAtan, datan2 as tsAtan2 } from '../atan.ts';
import { dexp as tsExp } from '../exp.ts';
import { dhypot as tsHypot } from '../hypot.ts';
import { dlog as tsLog } from '../log.ts';
import { dpow as tsPow } from '../pow.ts';
import { dcos as tsCos, dsin as tsSin, dtan as tsTan } from '../trig.ts';
import { ELEM_WASM_B64, POW_WASM_B64, REMPIO2_WASM_B64, TRIG_WASM_B64 } from './bytes.ts';

/** Compiled WebAssembly modules for structured-clone sharing across workers via `postMessage`. */
export interface DetmathWasmModules {
  readonly elem: WebAssembly.Module;
  readonly pow: WebAssembly.Module;
  readonly rempio2: WebAssembly.Module;
  readonly trig: WebAssembly.Module;
}

const B64_LUT = /* @__PURE__ */ (() => {
  const lut = new Int16Array(128).fill(-1);
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < chars.length; i++) {
    lut[chars.charCodeAt(i)] = i;
  }
  return lut;
})();

function decodeBase64Pure(b64: string): Uint8Array<ArrayBuffer> {
  let end = b64.length;
  while (end > 0 && b64.charCodeAt(end - 1) === 61) end--;
  const out = new Uint8Array(new ArrayBuffer((end * 3) >>> 2));
  let p = 0;
  for (let i = 0; i < end; ) {
    const a = B64_LUT[b64.charCodeAt(i++) & 127] ?? -1;
    const b = B64_LUT[b64.charCodeAt(i++) & 127] ?? -1;
    const c = i < end ? (B64_LUT[b64.charCodeAt(i++) & 127] ?? -1) : -1;
    const d = i < end ? (B64_LUT[b64.charCodeAt(i++) & 127] ?? -1) : -1;
    if (a < 0 || b < 0) break;
    out[p++] = (a << 2) | (b >> 4);
    if (c >= 0) out[p++] = ((b & 15) << 4) | (c >> 2);
    if (d >= 0) out[p++] = ((c & 3) << 6) | d;
  }
  return out.subarray(0, p) as Uint8Array<ArrayBuffer>;
}

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  if (typeof atob === 'function') {
    const bin = atob(b64);
    const out = new Uint8Array(new ArrayBuffer(bin.length));
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  return decodeBase64Pure(b64);
}

let elemBytes: Uint8Array<ArrayBuffer> | null = null;
let powBytes: Uint8Array<ArrayBuffer> | null = null;
let rempio2Bytes: Uint8Array<ArrayBuffer> | null = null;
let trigBytes: Uint8Array<ArrayBuffer> | null = null;

export function getElemWasmBytes(): Uint8Array<ArrayBuffer> {
  if (elemBytes === null) elemBytes = decodeBase64(ELEM_WASM_B64);
  return elemBytes;
}

export function getPowWasmBytes(): Uint8Array<ArrayBuffer> {
  if (powBytes === null) powBytes = decodeBase64(POW_WASM_B64);
  return powBytes;
}

export function getRempio2WasmBytes(): Uint8Array<ArrayBuffer> {
  if (rempio2Bytes === null) rempio2Bytes = decodeBase64(REMPIO2_WASM_B64);
  return rempio2Bytes;
}

export function getTrigWasmBytes(): Uint8Array<ArrayBuffer> {
  if (trigBytes === null) trigBytes = decodeBase64(TRIG_WASM_B64);
  return trigBytes;
}

interface ElemExports {
  mem: WebAssembly.Memory;
  dexp(x: number): number;
  dlog(x: number): number;
  dhypot(x: number, y: number): number;
  datan(x: number): number;
  datan2(y: number, x: number): number;
  dexp_batch(inPtr: number, outPtr: number, n: number): void;
  dlog_batch(inPtr: number, outPtr: number, n: number): void;
  datan2_batch(inYPtr: number, inXPtr: number, outPtr: number, n: number): void;
}

interface PowExports {
  mem: WebAssembly.Memory;
  dpow(x: number, y: number): number;
  dpow_batch(inAPtr: number, inBPtr: number, outPtr: number, n: number): void;
}

interface RemExports {
  mem: WebAssembly.Memory;
  rempio2(x: number): number;
}

interface TrigExports {
  dsin(x: number): number;
  dcos(x: number): number;
  dtan(x: number): number;
  dsin_batch(inPtr: number, outPtr: number, n: number): void;
  dcos_batch(inPtr: number, outPtr: number, n: number): void;
  dtan_batch(inPtr: number, outPtr: number, n: number): void;
}

let elemModule: WebAssembly.Module | null = null;
let powModule: WebAssembly.Module | null = null;
let rempio2Module: WebAssembly.Module | null = null;
let trigModule: WebAssembly.Module | null = null;

function getElemModule(): WebAssembly.Module {
  if (elemModule === null) elemModule = new WebAssembly.Module(getElemWasmBytes());
  return elemModule;
}

function getPowModule(): WebAssembly.Module {
  if (powModule === null) powModule = new WebAssembly.Module(getPowWasmBytes());
  return powModule;
}

function getRempio2Module(): WebAssembly.Module {
  if (rempio2Module === null) rempio2Module = new WebAssembly.Module(getRempio2WasmBytes());
  return rempio2Module;
}

function getTrigModule(): WebAssembly.Module {
  if (trigModule === null) trigModule = new WebAssembly.Module(getTrigWasmBytes());
  return trigModule;
}

/**
 * Returns all four compiled WebAssembly modules (compiling any not yet cached or seeded) without
 * instantiating unused module instances or allocating batch scratch views. Pass the returned
 * object across threads with `postMessage` and install it via `seedDetmathWasmModules`.
 */
export function getDetmathWasmModules(): DetmathWasmModules {
  return {
    elem: getElemModule(),
    pow: getPowModule(),
    rempio2: getRempio2Module(),
    trig: getTrigModule(),
  };
}

type ExportSpec = readonly [name: string, kind: WebAssembly.ImportExportKind];
type ImportSpec = readonly [module: string, name: string, kind: WebAssembly.ImportExportKind];

const ELEM_EXPORTS: readonly ExportSpec[] = [
  ['mem', 'memory'],
  ['dexp', 'function'],
  ['dlog', 'function'],
  ['dhypot', 'function'],
  ['datan', 'function'],
  ['datan2', 'function'],
  ['dexp_batch', 'function'],
  ['dlog_batch', 'function'],
  ['datan2_batch', 'function'],
];

const POW_EXPORTS: readonly ExportSpec[] = [
  ['mem', 'memory'],
  ['dpow', 'function'],
  ['dpow_batch', 'function'],
];

const REMPIO2_EXPORTS: readonly ExportSpec[] = [
  ['mem', 'memory'],
  ['rempio2', 'function'],
];

const TRIG_IMPORTS: readonly ImportSpec[] = [
  ['rem', 'mem', 'memory'],
  ['rem', 'rempio2', 'function'],
];

const TRIG_EXPORTS: readonly ExportSpec[] = [
  ['dsin', 'function'],
  ['dcos', 'function'],
  ['dtan', 'function'],
  ['dsin_batch', 'function'],
  ['dcos_batch', 'function'],
  ['dtan_batch', 'function'],
];

function matchesModuleSignature(
  mod: unknown,
  requiredExports: readonly ExportSpec[],
  allowedImports: readonly ImportSpec[] = [],
): mod is WebAssembly.Module {
  if (!hasWasmRuntime() || !(mod instanceof WebAssembly.Module)) return false;
  try {
    const imports = WebAssembly.Module.imports(mod);
    if (imports.length !== allowedImports.length) return false;
    for (const imp of imports) {
      if (
        !allowedImports.some(([m, n, k]) => imp.module === m && imp.name === n && imp.kind === k)
      ) {
        return false;
      }
    }
    const exports = WebAssembly.Module.exports(mod);
    for (const [name, kind] of requiredExports) {
      if (!exports.some((e) => e.name === name && e.kind === kind)) return false;
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Installs pre-compiled WebAssembly modules (typically received via structured clone from another
 * thread) for any module slot not yet compiled in this realm, avoiding redundant base64 decoding
 * and compilation on first use. Swapped or foreign modules that do not match the expected slot
 * signature are ignored so they cannot poison lazy instantiation.
 */
export function seedDetmathWasmModules(modules: Partial<DetmathWasmModules>): void {
  if (!modules || typeof modules !== 'object' || Array.isArray(modules)) return;
  if (
    elemModule === null &&
    Object.hasOwn(modules, 'elem') &&
    matchesModuleSignature(modules.elem, ELEM_EXPORTS)
  ) {
    elemModule = modules.elem;
    elemFailed = false;
    if (elemExports === null) {
      dexp = lazyDexp;
      dlog = lazyDlog;
      dhypot = lazyDhypot;
      datan = lazyDatan;
      datan2 = lazyDatan2;
    }
  }
  if (
    powModule === null &&
    Object.hasOwn(modules, 'pow') &&
    matchesModuleSignature(modules.pow, POW_EXPORTS)
  ) {
    powModule = modules.pow;
    powFailed = false;
    if (powExports === null) {
      dpow = lazyDpow;
    }
  }
  if (
    rempio2Module === null &&
    Object.hasOwn(modules, 'rempio2') &&
    matchesModuleSignature(modules.rempio2, REMPIO2_EXPORTS)
  ) {
    rempio2Module = modules.rempio2;
    remFailed = false;
    if (trigExports === null) {
      trigFailed = false;
      dsin = lazyDsin;
      dcos = lazyDcos;
      dtan = lazyDtan;
    }
  }
  if (
    trigModule === null &&
    Object.hasOwn(modules, 'trig') &&
    matchesModuleSignature(modules.trig, TRIG_EXPORTS, TRIG_IMPORTS)
  ) {
    trigModule = modules.trig;
    trigFailed = false;
    if (trigExports === null) {
      dsin = lazyDsin;
      dcos = lazyDcos;
      dtan = lazyDtan;
    }
  }
}

let elemExports: ElemExports | null = null;
let powExports: PowExports | null = null;
let remExports: RemExports | null = null;
let trigExports: TrigExports | null = null;
let elemFailed = false;
let powFailed = false;
let remFailed = false;
let trigFailed = false;

function hasWasmRuntime(): boolean {
  return (
    typeof WebAssembly !== 'undefined' &&
    typeof WebAssembly.Module === 'function' &&
    typeof WebAssembly.Instance === 'function'
  );
}

function disableElemWasm(): null {
  elemFailed = true;
  dexp = tsExp;
  dlog = tsLog;
  dhypot = tsHypot;
  datan = tsAtan;
  datan2 = tsAtan2;
  return null;
}

function disablePowWasm(): null {
  powFailed = true;
  dpow = tsPow;
  return null;
}

function disableTrigWasm(): null {
  trigFailed = true;
  dsin = tsSin;
  dcos = tsCos;
  dtan = tsTan;
  return null;
}

function getElem(): ElemExports | null {
  if (elemFailed) return null;
  if (elemExports === null) {
    try {
      if (!hasWasmRuntime()) return disableElemWasm();
      const exports = new WebAssembly.Instance(getElemModule()).exports as unknown as ElemExports;
      elemExports = exports;
      dexp = exports.dexp;
      dlog = exports.dlog;
      dhypot = exports.dhypot;
      datan = exports.datan;
      datan2 = exports.datan2;
    } catch {
      return disableElemWasm();
    }
  }
  return elemExports;
}

function getPow(): PowExports | null {
  if (powFailed) return null;
  if (powExports === null) {
    try {
      if (!hasWasmRuntime()) return disablePowWasm();
      const exports = new WebAssembly.Instance(getPowModule()).exports as unknown as PowExports;
      powExports = exports;
      dpow = exports.dpow;
    } catch {
      return disablePowWasm();
    }
  }
  return powExports;
}

function getRem(): RemExports | null {
  if (remFailed) return null;
  if (remExports === null) {
    try {
      if (!hasWasmRuntime()) {
        remFailed = true;
        return null;
      }
      remExports = new WebAssembly.Instance(getRempio2Module()).exports as unknown as RemExports;
    } catch {
      remFailed = true;
      return null;
    }
  }
  return remExports;
}

function getTrig(): TrigExports | null {
  if (trigFailed) return null;
  if (trigExports === null) {
    try {
      if (!hasWasmRuntime()) return disableTrigWasm();
      const rem = getRem();
      if (rem === null) return disableTrigWasm();
      const exports = new WebAssembly.Instance(getTrigModule(), {
        rem: { mem: rem.mem, rempio2: rem.rempio2 },
      }).exports as unknown as TrigExports;
      trigExports = exports;
      dsin = exports.dsin;
      dcos = exports.dcos;
      dtan = exports.dtan;
    } catch {
      remExports = null;
      remFailed = true;
      return disableTrigWasm();
    }
  }
  return trigExports;
}

const lazyDexp = (x: number): number => getElem()?.dexp(x) ?? tsExp(x);
const lazyDlog = (x: number): number => getElem()?.dlog(x) ?? tsLog(x);
const lazyDhypot = (x: number, y: number): number => getElem()?.dhypot(x, y) ?? tsHypot(x, y);
const lazyDatan = (x: number): number => getElem()?.datan(x) ?? tsAtan(x);
const lazyDatan2 = (y: number, x: number): number => getElem()?.datan2(y, x) ?? tsAtan2(y, x);
const lazyDpow = (x: number, y: number): number => getPow()?.dpow(x, y) ?? tsPow(x, y);
const lazyDsin = (x: number): number => getTrig()?.dsin(x) ?? tsSin(x);
const lazyDcos = (x: number): number => getTrig()?.dcos(x) ?? tsCos(x);
const lazyDtan = (x: number): number => getTrig()?.dtan(x) ?? tsTan(x);

// Live bindings replaced with direct Wasm exports (or bit-exact TS fallbacks on OOM) on first call.
export let dexp: (x: number) => number = lazyDexp;
export let dlog: (x: number) => number = lazyDlog;
export let dhypot: (x: number, y: number) => number = lazyDhypot;
export let datan: (x: number) => number = lazyDatan;
export let datan2: (y: number, x: number) => number = lazyDatan2;
export let dpow: (x: number, y: number) => number = lazyDpow;
export let dsin: (x: number) => number = lazyDsin;
export let dcos: (x: number) => number = lazyDcos;
export let dtan: (x: number) => number = lazyDtan;

// Bulk scratch layout (all modules allocate 2 pages = 131,072 bytes; 0..4095 reserved for static data):
//   [4096 .. 36864):   bufA (4096 f64s)
//   [36864 .. 69632):  bufB (4096 f64s)
//   [69632 .. 102400): bufOut (4096 f64s)
const CHUNK = 4096;
const PTR_A = 4096;
const PTR_B = PTR_A + CHUNK * 8;
const PTR_OUT = PTR_B + CHUNK * 8;

interface BinaryBatchViews {
  readonly a: Float64Array;
  readonly b: Float64Array;
  readonly out: Float64Array;
}

interface UnaryBatchViews {
  readonly a: Float64Array;
  readonly out: Float64Array;
}

let elemViews: BinaryBatchViews | null = null;
let powViews: BinaryBatchViews | null = null;
let trigViews: UnaryBatchViews | null = null;

function getElemViews(exports: ElemExports): BinaryBatchViews {
  const { buffer } = exports.mem;
  if (elemViews === null || elemViews.a.buffer !== buffer) {
    elemViews = {
      a: new Float64Array(buffer, PTR_A, CHUNK),
      b: new Float64Array(buffer, PTR_B, CHUNK),
      out: new Float64Array(buffer, PTR_OUT, CHUNK),
    };
  }
  return elemViews;
}

function getPowViews(exports: PowExports): BinaryBatchViews {
  const { buffer } = exports.mem;
  if (powViews === null || powViews.a.buffer !== buffer) {
    powViews = {
      a: new Float64Array(buffer, PTR_A, CHUNK),
      b: new Float64Array(buffer, PTR_B, CHUNK),
      out: new Float64Array(buffer, PTR_OUT, CHUNK),
    };
  }
  return powViews;
}

function getTrigViews(rem: RemExports): UnaryBatchViews {
  const { buffer } = rem.mem;
  if (trigViews === null || trigViews.a.buffer !== buffer) {
    trigViews = {
      a: new Float64Array(buffer, PTR_A, CHUNK),
      out: new Float64Array(buffer, PTR_OUT, CHUNK),
    };
  }
  return trigViews;
}

function overlapsForward(src: Float64Array, dst: Float64Array, minLen = CHUNK): boolean {
  if (src.buffer !== dst.buffer || src.length <= minLen) return false;
  const srcStart = src.byteOffset;
  const srcEnd = srcStart + src.byteLength;
  const dstStart = dst.byteOffset;
  return dstStart > srcStart && dstStart < srcEnd;
}

function runUnaryTsBatch(
  xs: Float64Array,
  dst: Float64Array,
  fn: (x: number) => number,
  startIndex = 0,
): Float64Array {
  const safe = overlapsForward(xs, dst, 0) ? new Float64Array(xs) : xs;
  for (let i = startIndex; i < safe.length; i++) {
    dst[i] = fn(safe[i] as number);
  }
  return dst;
}

function runBinaryTsBatch(
  a: Float64Array,
  b: Float64Array,
  dst: Float64Array,
  fn: (x: number, y: number) => number,
  startIndex = 0,
): Float64Array {
  const safeA = overlapsForward(a, dst, 0) ? new Float64Array(a) : a;
  const safeB = overlapsForward(b, dst, 0) ? new Float64Array(b) : b;
  for (let i = startIndex; i < safeA.length; i++) {
    dst[i] = fn(safeA[i] as number, safeB[i] as number);
  }
  return dst;
}

function runUnaryBatch(
  src: Float64Array,
  dst: Float64Array,
  bufIn: Float64Array,
  bufOut: Float64Array,
  fn: (inPtr: number, outPtr: number, n: number) => void,
  tsFn: (x: number) => number,
): Float64Array {
  if (dst.length < src.length) {
    throw new RangeError(`output buffer length ${dst.length} < input length ${src.length}`);
  }
  const safeSrc = overlapsForward(src, dst) ? new Float64Array(src) : src;
  let offset = 0;
  try {
    for (; offset < safeSrc.length; offset += CHUNK) {
      const n = Math.min(CHUNK, safeSrc.length - offset);
      bufIn.set(safeSrc.subarray(offset, offset + n));
      fn(PTR_A, PTR_OUT, n);
      dst.set(bufOut.subarray(0, n), offset);
    }
    return dst;
  } catch {
    return runUnaryTsBatch(safeSrc, dst, tsFn, offset);
  }
}

function runBinaryBatch(
  a: Float64Array,
  b: Float64Array,
  dst: Float64Array,
  bufA: Float64Array,
  bufB: Float64Array,
  bufOut: Float64Array,
  fn: (inAPtr: number, inBPtr: number, outPtr: number, n: number) => void,
  tsFn: (x: number, y: number) => number,
): Float64Array {
  if (a.length !== b.length) {
    throw new RangeError(`input buffer lengths differ (${a.length} !== ${b.length})`);
  }
  if (dst.length < a.length) {
    throw new RangeError(`output buffer length ${dst.length} < input length ${a.length}`);
  }
  const safeA = overlapsForward(a, dst) ? new Float64Array(a) : a;
  const safeB = overlapsForward(b, dst) ? new Float64Array(b) : b;
  let offset = 0;
  try {
    for (; offset < safeA.length; offset += CHUNK) {
      const n = Math.min(CHUNK, safeA.length - offset);
      bufA.set(safeA.subarray(offset, offset + n));
      bufB.set(safeB.subarray(offset, offset + n));
      fn(PTR_A, PTR_B, PTR_OUT, n);
      dst.set(bufOut.subarray(0, n), offset);
    }
    return dst;
  } catch {
    return runBinaryTsBatch(safeA, safeB, dst, tsFn, offset);
  }
}

function resolveUnaryOut(xs: Float64Array, out: Float64Array | undefined): Float64Array {
  if (!(xs instanceof Float64Array)) {
    throw new RangeError('detmath batch input must be a Float64Array');
  }
  if (out !== undefined) {
    if (!(out instanceof Float64Array)) {
      throw new RangeError('detmath batch output must be a Float64Array');
    }
    if (out.length < xs.length) {
      throw new RangeError(`output buffer length ${out.length} < input length ${xs.length}`);
    }
    return out;
  }
  return new Float64Array(xs.length);
}

function resolveBinaryOut(
  a: Float64Array,
  b: Float64Array,
  out: Float64Array | undefined,
): Float64Array {
  if (!(a instanceof Float64Array) || !(b instanceof Float64Array)) {
    throw new RangeError('detmath batch inputs must be Float64Arrays');
  }
  if (a.length !== b.length) {
    throw new RangeError(`input buffer lengths differ (${a.length} !== ${b.length})`);
  }
  if (out !== undefined) {
    if (!(out instanceof Float64Array)) {
      throw new RangeError('detmath batch output must be a Float64Array');
    }
    if (out.length < a.length) {
      throw new RangeError(`output buffer length ${out.length} < input length ${a.length}`);
    }
    return out;
  }
  return new Float64Array(a.length);
}

/** Bulk deterministic sine over a Float64Array inside WebAssembly linear memory. */
export function dsinBatch(xs: Float64Array, out?: Float64Array): Float64Array {
  const dst = resolveUnaryOut(xs, out);
  if (xs.length === 0) return dst;
  const trig = getTrig();
  const rem = trig ? getRem() : null;
  if (!trig || !rem) return runUnaryTsBatch(xs, dst, tsSin);
  let views: UnaryBatchViews;
  try {
    views = getTrigViews(rem);
  } catch {
    return runUnaryTsBatch(xs, dst, tsSin);
  }
  return runUnaryBatch(xs, dst, views.a, views.out, trig.dsin_batch, tsSin);
}

/** Bulk deterministic cosine over a Float64Array inside WebAssembly linear memory. */
export function dcosBatch(xs: Float64Array, out?: Float64Array): Float64Array {
  const dst = resolveUnaryOut(xs, out);
  if (xs.length === 0) return dst;
  const trig = getTrig();
  const rem = trig ? getRem() : null;
  if (!trig || !rem) return runUnaryTsBatch(xs, dst, tsCos);
  let views: UnaryBatchViews;
  try {
    views = getTrigViews(rem);
  } catch {
    return runUnaryTsBatch(xs, dst, tsCos);
  }
  return runUnaryBatch(xs, dst, views.a, views.out, trig.dcos_batch, tsCos);
}

/** Bulk deterministic tangent over a Float64Array inside WebAssembly linear memory. */
export function dtanBatch(xs: Float64Array, out?: Float64Array): Float64Array {
  const dst = resolveUnaryOut(xs, out);
  if (xs.length === 0) return dst;
  const trig = getTrig();
  const rem = trig ? getRem() : null;
  if (!trig || !rem) return runUnaryTsBatch(xs, dst, tsTan);
  let views: UnaryBatchViews;
  try {
    views = getTrigViews(rem);
  } catch {
    return runUnaryTsBatch(xs, dst, tsTan);
  }
  return runUnaryBatch(xs, dst, views.a, views.out, trig.dtan_batch, tsTan);
}

/** Bulk deterministic exp over a Float64Array inside WebAssembly linear memory. */
export function dexpBatch(xs: Float64Array, out?: Float64Array): Float64Array {
  const dst = resolveUnaryOut(xs, out);
  if (xs.length === 0) return dst;
  const elem = getElem();
  if (!elem) return runUnaryTsBatch(xs, dst, tsExp);
  let views: BinaryBatchViews;
  try {
    views = getElemViews(elem);
  } catch {
    return runUnaryTsBatch(xs, dst, tsExp);
  }
  return runUnaryBatch(xs, dst, views.a, views.out, elem.dexp_batch, tsExp);
}

/** Bulk deterministic natural log over a Float64Array inside WebAssembly linear memory. */
export function dlogBatch(xs: Float64Array, out?: Float64Array): Float64Array {
  const dst = resolveUnaryOut(xs, out);
  if (xs.length === 0) return dst;
  const elem = getElem();
  if (!elem) return runUnaryTsBatch(xs, dst, tsLog);
  let views: BinaryBatchViews;
  try {
    views = getElemViews(elem);
  } catch {
    return runUnaryTsBatch(xs, dst, tsLog);
  }
  return runUnaryBatch(xs, dst, views.a, views.out, elem.dlog_batch, tsLog);
}

/** Bulk deterministic pow(x, y) over Float64Arrays inside WebAssembly linear memory. */
export function dpowBatch(xs: Float64Array, ys: Float64Array, out?: Float64Array): Float64Array {
  const dst = resolveBinaryOut(xs, ys, out);
  if (xs.length === 0) return dst;
  const pow = getPow();
  if (!pow) return runBinaryTsBatch(xs, ys, dst, tsPow);
  let views: BinaryBatchViews;
  try {
    views = getPowViews(pow);
  } catch {
    return runBinaryTsBatch(xs, ys, dst, tsPow);
  }
  return runBinaryBatch(xs, ys, dst, views.a, views.b, views.out, pow.dpow_batch, tsPow);
}

/** Bulk deterministic atan2(y, x) over Float64Arrays inside WebAssembly linear memory. */
export function datan2Batch(ys: Float64Array, xs: Float64Array, out?: Float64Array): Float64Array {
  const dst = resolveBinaryOut(ys, xs, out);
  if (ys.length === 0) return dst;
  const elem = getElem();
  if (!elem) return runBinaryTsBatch(ys, xs, dst, tsAtan2);
  let views: BinaryBatchViews;
  try {
    views = getElemViews(elem);
  } catch {
    return runBinaryTsBatch(ys, xs, dst, tsAtan2);
  }
  return runBinaryBatch(ys, xs, dst, views.a, views.b, views.out, elem.datan2_batch, tsAtan2);
}

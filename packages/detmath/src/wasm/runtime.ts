// Lazy synchronous WebAssembly runtime for @arcward/detmath (decision 2026-12-08-detmath-webassembly).
// All four modules are strictly <= 4,096 bytes so synchronous `new WebAssembly.Module` succeeds
// on browser main threads, Web Workers, and Node without making the public API async.
// Each module's base64 decode, compilation, instantiation, and batch scratch Float64Array views
// are deferred until first use. Scalar exports use ES live bindings overwritten with the raw Wasm
// exports on first invocation so steady-state calls through module bindings pay zero wrapper cost.
import { ELEM_WASM_B64, POW_WASM_B64, REMPIO2_WASM_B64, TRIG_WASM_B64 } from './bytes.ts';

/** Compiled WebAssembly modules for structured-clone sharing across workers via `postMessage`. */
export interface DetmathWasmModules {
  readonly elem: WebAssembly.Module;
  readonly pow: WebAssembly.Module;
  readonly rempio2: WebAssembly.Module;
  readonly trig: WebAssembly.Module;
}

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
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

/**
 * Installs pre-compiled WebAssembly modules (typically received via structured clone from another
 * thread) for any module slot not yet compiled in this realm, avoiding redundant base64 decoding
 * and compilation on first use.
 */
export function seedDetmathWasmModules(modules: Partial<DetmathWasmModules>): void {
  if (!modules || typeof modules !== 'object') return;
  if (elemModule === null && modules.elem instanceof WebAssembly.Module) elemModule = modules.elem;
  if (powModule === null && modules.pow instanceof WebAssembly.Module) powModule = modules.pow;
  if (rempio2Module === null && modules.rempio2 instanceof WebAssembly.Module) {
    rempio2Module = modules.rempio2;
  }
  if (trigModule === null && modules.trig instanceof WebAssembly.Module) trigModule = modules.trig;
}

let elemExports: ElemExports | null = null;
let powExports: PowExports | null = null;
let remExports: RemExports | null = null;
let trigExports: TrigExports | null = null;

function getElem(): ElemExports {
  if (elemExports === null) {
    const exports = new WebAssembly.Instance(getElemModule()).exports as unknown as ElemExports;
    elemExports = exports;
    dexp = exports.dexp;
    dlog = exports.dlog;
    dhypot = exports.dhypot;
    datan = exports.datan;
    datan2 = exports.datan2;
  }
  return elemExports;
}

function getPow(): PowExports {
  if (powExports === null) {
    const exports = new WebAssembly.Instance(getPowModule()).exports as unknown as PowExports;
    powExports = exports;
    dpow = exports.dpow;
  }
  return powExports;
}

function getRem(): RemExports {
  if (remExports === null) {
    remExports = new WebAssembly.Instance(getRempio2Module()).exports as unknown as RemExports;
  }
  return remExports;
}

function getTrig(): TrigExports {
  if (trigExports === null) {
    const rem = getRem();
    const exports = new WebAssembly.Instance(getTrigModule(), {
      rem: { mem: rem.mem, rempio2: rem.rempio2 },
    }).exports as unknown as TrigExports;
    trigExports = exports;
    dsin = exports.dsin;
    dcos = exports.dcos;
    dtan = exports.dtan;
  }
  return trigExports;
}

// Live bindings replaced with direct Wasm exports on first call to each module.
export let dexp: (x: number) => number = (x) => getElem().dexp(x);
export let dlog: (x: number) => number = (x) => getElem().dlog(x);
export let dhypot: (x: number, y: number) => number = (x, y) => getElem().dhypot(x, y);
export let datan: (x: number) => number = (x) => getElem().datan(x);
export let datan2: (y: number, x: number) => number = (y, x) => getElem().datan2(y, x);
export let dpow: (x: number, y: number) => number = (x, y) => getPow().dpow(x, y);
export let dsin: (x: number) => number = (x) => getTrig().dsin(x);
export let dcos: (x: number) => number = (x) => getTrig().dcos(x);
export let dtan: (x: number) => number = (x) => getTrig().dtan(x);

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
  if (elemViews === null) {
    const { buffer } = exports.mem;
    elemViews = {
      a: new Float64Array(buffer, PTR_A, CHUNK),
      b: new Float64Array(buffer, PTR_B, CHUNK),
      out: new Float64Array(buffer, PTR_OUT, CHUNK),
    };
  }
  return elemViews;
}

function getPowViews(exports: PowExports): BinaryBatchViews {
  if (powViews === null) {
    const { buffer } = exports.mem;
    powViews = {
      a: new Float64Array(buffer, PTR_A, CHUNK),
      b: new Float64Array(buffer, PTR_B, CHUNK),
      out: new Float64Array(buffer, PTR_OUT, CHUNK),
    };
  }
  return powViews;
}

function getTrigViews(): UnaryBatchViews {
  if (trigViews === null) {
    const { buffer } = getRem().mem;
    trigViews = {
      a: new Float64Array(buffer, PTR_A, CHUNK),
      out: new Float64Array(buffer, PTR_OUT, CHUNK),
    };
  }
  return trigViews;
}

function overlapsForward(src: Float64Array, dst: Float64Array): boolean {
  if (src.buffer !== dst.buffer || src.length <= CHUNK) return false;
  const srcStart = src.byteOffset;
  const srcEnd = srcStart + src.byteLength;
  const dstStart = dst.byteOffset;
  return dstStart > srcStart && dstStart < srcEnd;
}

function runUnaryBatch(
  src: Float64Array,
  dst: Float64Array,
  bufIn: Float64Array,
  bufOut: Float64Array,
  fn: (inPtr: number, outPtr: number, n: number) => void,
): Float64Array {
  if (dst.length < src.length) {
    throw new RangeError(`output buffer length ${dst.length} < input length ${src.length}`);
  }
  const safeSrc = overlapsForward(src, dst) ? new Float64Array(src) : src;
  for (let offset = 0; offset < safeSrc.length; offset += CHUNK) {
    const n = Math.min(CHUNK, safeSrc.length - offset);
    bufIn.set(safeSrc.subarray(offset, offset + n));
    fn(PTR_A, PTR_OUT, n);
    dst.set(bufOut.subarray(0, n), offset);
  }
  return dst;
}

function runBinaryBatch(
  a: Float64Array,
  b: Float64Array,
  dst: Float64Array,
  bufA: Float64Array,
  bufB: Float64Array,
  bufOut: Float64Array,
  fn: (inAPtr: number, inBPtr: number, outPtr: number, n: number) => void,
): Float64Array {
  if (a.length !== b.length) {
    throw new RangeError(`input buffer lengths differ (${a.length} !== ${b.length})`);
  }
  if (dst.length < a.length) {
    throw new RangeError(`output buffer length ${dst.length} < input length ${a.length}`);
  }
  const safeA = overlapsForward(a, dst) ? new Float64Array(a) : a;
  const safeB = overlapsForward(b, dst) ? new Float64Array(b) : b;
  for (let offset = 0; offset < safeA.length; offset += CHUNK) {
    const n = Math.min(CHUNK, safeA.length - offset);
    bufA.set(safeA.subarray(offset, offset + n));
    bufB.set(safeB.subarray(offset, offset + n));
    fn(PTR_A, PTR_B, PTR_OUT, n);
    dst.set(bufOut.subarray(0, n), offset);
  }
  return dst;
}

/** Bulk deterministic sine over a Float64Array inside WebAssembly linear memory. */
export function dsinBatch(
  xs: Float64Array,
  out: Float64Array = new Float64Array(xs.length),
): Float64Array {
  const trig = getTrig();
  const views = getTrigViews();
  return runUnaryBatch(xs, out, views.a, views.out, trig.dsin_batch);
}

/** Bulk deterministic cosine over a Float64Array inside WebAssembly linear memory. */
export function dcosBatch(
  xs: Float64Array,
  out: Float64Array = new Float64Array(xs.length),
): Float64Array {
  const trig = getTrig();
  const views = getTrigViews();
  return runUnaryBatch(xs, out, views.a, views.out, trig.dcos_batch);
}

/** Bulk deterministic tangent over a Float64Array inside WebAssembly linear memory. */
export function dtanBatch(
  xs: Float64Array,
  out: Float64Array = new Float64Array(xs.length),
): Float64Array {
  const trig = getTrig();
  const views = getTrigViews();
  return runUnaryBatch(xs, out, views.a, views.out, trig.dtan_batch);
}

/** Bulk deterministic exp over a Float64Array inside WebAssembly linear memory. */
export function dexpBatch(
  xs: Float64Array,
  out: Float64Array = new Float64Array(xs.length),
): Float64Array {
  const elem = getElem();
  const views = getElemViews(elem);
  return runUnaryBatch(xs, out, views.a, views.out, elem.dexp_batch);
}

/** Bulk deterministic natural log over a Float64Array inside WebAssembly linear memory. */
export function dlogBatch(
  xs: Float64Array,
  out: Float64Array = new Float64Array(xs.length),
): Float64Array {
  const elem = getElem();
  const views = getElemViews(elem);
  return runUnaryBatch(xs, out, views.a, views.out, elem.dlog_batch);
}

/** Bulk deterministic pow(x, y) over Float64Arrays inside WebAssembly linear memory. */
export function dpowBatch(
  xs: Float64Array,
  ys: Float64Array,
  out: Float64Array = new Float64Array(xs.length),
): Float64Array {
  const pow = getPow();
  const views = getPowViews(pow);
  return runBinaryBatch(xs, ys, out, views.a, views.b, views.out, pow.dpow_batch);
}

/** Bulk deterministic atan2(y, x) over Float64Arrays inside WebAssembly linear memory. */
export function datan2Batch(
  ys: Float64Array,
  xs: Float64Array,
  out: Float64Array = new Float64Array(ys.length),
): Float64Array {
  const elem = getElem();
  const views = getElemViews(elem);
  return runBinaryBatch(ys, xs, out, views.a, views.b, views.out, elem.datan2_batch);
}

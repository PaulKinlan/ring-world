// Elementary scalar Wasm runtime (elem.wasm: dexp, dlog, dhypot, datan, datan2).
import { datan as tsAtan, datan2 as tsAtan2 } from '../atan.ts';
import { dexp as tsExp } from '../exp.ts';
import { dhypot as tsHypot } from '../hypot.ts';
import { dlog as tsLog } from '../log.ts';
import { ELEM_WASM_B64 } from './bytes-elem.ts';
import { decodeBase64, type ExportSpec, hasWasmRuntime, matchesModuleSignature } from './common.ts';

export interface ElemExports {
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

let elemBytes: Uint8Array<ArrayBuffer> | null = null;
let elemModule: WebAssembly.Module | null = null;
let elemExports: ElemExports | null = null;
let elemFailed = false;

export function getElemWasmBytes(): Uint8Array<ArrayBuffer> {
  if (elemBytes === null) elemBytes = decodeBase64(ELEM_WASM_B64);
  return elemBytes;
}

export function getElemModule(): WebAssembly.Module {
  if (elemModule === null) elemModule = new WebAssembly.Module(getElemWasmBytes());
  return elemModule;
}

export function seedElemModule(mod: unknown): void {
  if (elemModule === null && matchesModuleSignature(mod, ELEM_EXPORTS)) {
    elemModule = mod;
    elemFailed = false;
    if (elemExports === null) {
      dexp = lazyDexp;
      dlog = lazyDlog;
      dhypot = lazyDhypot;
      datan = lazyDatan;
      datan2 = lazyDatan2;
    }
  }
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

export function getElem(): ElemExports | null {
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

const lazyDexp = (x: number): number => getElem()?.dexp(x) ?? tsExp(x);
const lazyDlog = (x: number): number => getElem()?.dlog(x) ?? tsLog(x);
const lazyDhypot = (x: number, y: number): number => getElem()?.dhypot(x, y) ?? tsHypot(x, y);
const lazyDatan = (x: number): number => getElem()?.datan(x) ?? tsAtan(x);
const lazyDatan2 = (y: number, x: number): number => getElem()?.datan2(y, x) ?? tsAtan2(y, x);

export let dexp: (x: number) => number = lazyDexp;
export let dlog: (x: number) => number = lazyDlog;
export let dhypot: (x: number, y: number) => number = lazyDhypot;
export let datan: (x: number) => number = lazyDatan;
export let datan2: (y: number, x: number) => number = lazyDatan2;

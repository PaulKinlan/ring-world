// Synchronous <= 4,096 B zero-import WAT/WASM runtime for 24-glyph builder alphabets
// (`packages/worldgen/src/lore/glyphs.ts`). Gracefully falls back to `null` (triggering
// `generateCultureGlyphsTs`) when WebAssembly compilation is unavailable or disabled.
import { createWasmIdleController } from '../../context/wasm-idle.ts';
import {
  type BuilderGlyph,
  type BuilderStyleFamily,
  type GlyphStroke,
  type GlyphSymmetry,
  LORE_CONCEPT_IDS,
  type LoreConceptId,
} from '../types.ts';
import { LORE_GLYPHS_KERNEL_WASM_B64 } from './bytes.ts';

interface LoreGlyphsKernelExports {
  readonly memory: WebAssembly.Memory;
  generateCultureGlyphs(cultureSeed: number, style: number): void;
}

interface LoreGlyphsRuntime {
  readonly exports: LoreGlyphsKernelExports;
  readonly outI32: Int32Array;
}

const CONCEPT_SYMMETRY_LIST: readonly GlyphSymmetry[] = [
  'horizontal', // water
  'radial', // station
  'vertical', // rim
  'horizontal', // plates
  'radial', // sun
  'asymmetric', // breach
  'asymmetric', // spinward
  'asymmetric', // antispin
  'vertical', // north
  'vertical', // south
  'vertical', // depth
  'horizontal', // foundation
  'radial', // danger
  'asymmetric', // repair
  'radial', // machine
  'vertical', // garden
  'horizontal', // sea
  'asymmetric', // river
  'vertical', // vault
  'vertical', // gate
  'radial', // signal
  'radial', // origin
  'asymmetric', // fall
  'horizontal', // quiet
];

const STYLE_MAP: Readonly<Record<string, number>> = {
  monolith: 0,
  lattice: 1,
  terraced: 2,
  radial: 3,
};

const MVAL = new Float64Array(10001);
const MSTR = new Array<string>(10001);
for (let m = 0; m <= 10000; m++) {
  const v = m / 1000;
  MVAL[m] = v;
  MSTR[m] = String(v);
}

const B64_ALPHA = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_LUT = new Int16Array(128).fill(-1);
for (let i = 0; i < B64_ALPHA.length; i++) {
  B64_LUT[B64_ALPHA.charCodeAt(i)] = i;
}
B64_LUT[61] = 0;

const MAX_SIG_CACHE = 512;
const lineSigCache = new Map<number, string>();
const dotSigCache = new Map<number, string>();
const sigScratch: [string, string, string, string, string] = ['', '', '', '', ''];

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  const len = b64.length;
  let pad = 0;
  if (len > 0 && b64.charCodeAt(len - 1) === 61) pad++;
  if (len > 1 && b64.charCodeAt(len - 2) === 61) pad++;
  const out = new Uint8Array(new ArrayBuffer(((len * 3) >> 2) - pad));
  let p = 0;
  for (let i = 0; i < len; i += 4) {
    const a = B64_LUT[b64.charCodeAt(i)] ?? 0;
    const b = B64_LUT[b64.charCodeAt(i + 1)] ?? 0;
    const c = B64_LUT[b64.charCodeAt(i + 2)] ?? 0;
    const d = B64_LUT[b64.charCodeAt(i + 3)] ?? 0;
    const v = (a << 18) | (b << 12) | (c << 6) | d;
    out[p++] = (v >>> 16) & 0xff;
    if (p < out.length) out[p++] = (v >>> 8) & 0xff;
    if (p < out.length) out[p++] = v & 0xff;
  }
  return out;
}

let cachedModule: WebAssembly.Module | null | undefined;
let cachedRuntime: LoreGlyphsRuntime | null = null;
let forceTsFallback = false;
const idleController = createWasmIdleController(() => {
  cachedRuntime = null;
});

/** Releases the 1-page lore glyphs WASM instance while keeping the compiled Module cached. */
export function disposeLoreGlyphsWasmInstance(): void {
  idleController.dispose();
}

/** Test hook toggling the pure-TS fallback path (`true` forces TS parity execution). */
export function setForceLoreGlyphsTsFallback(force: boolean): void {
  forceTsFallback = force;
}

/** Reports whether the WASM kernel is currently active (respecting test fallback overrides). */
export function isLoreGlyphsWasmActive(): boolean {
  return getRuntime() !== null;
}

/** Returns the cached compiled `glyphs-kernel.wasm` Module, or `null` if unavailable. */
export function getLoreGlyphsWasmModule(): WebAssembly.Module | null {
  if (forceTsFallback) return null;
  if (cachedModule !== undefined) return cachedModule;
  try {
    if (typeof WebAssembly !== 'object' || typeof WebAssembly.Module !== 'function') {
      cachedModule = null;
      return null;
    }
    const bytes = decodeBase64(LORE_GLYPHS_KERNEL_WASM_B64);
    cachedModule = new WebAssembly.Module(bytes);
    return cachedModule;
  } catch {
    cachedModule = null;
    return null;
  }
}

function getRuntime(): LoreGlyphsRuntime | null {
  if (forceTsFallback) return null;
  if (cachedRuntime !== null) {
    idleController.touch();
    return cachedRuntime;
  }
  const mod = getLoreGlyphsWasmModule();
  if (mod === null) return null;
  try {
    const instance = new WebAssembly.Instance(mod);
    const exports = instance.exports as unknown as LoreGlyphsKernelExports;
    const outI32 = new Int32Array(exports.memory.buffer, 1024, 24 * 32);
    cachedRuntime = { exports, outI32 };
    idleController.touch();
    return cachedRuntime;
  } catch {
    cachedModule = null;
    cachedRuntime = null;
    return null;
  }
}

function mStr(m: number): string {
  return m >= 0 && m <= 10000 ? (MSTR[m] as string) : String(m / 1000);
}

function mVal(m: number): number {
  return m >= 0 && m <= 10000 ? (MVAL[m] as number) : m / 1000;
}

function getLineSig(ax: number, ay: number, bx: number, by: number): string {
  // Exact 40-bit integer key (< 2^53) covering [0..1000] coordinates without collisions.
  const k = ((ax * 1024 + ay) * 1024 + bx) * 1024 + by;
  let s = lineSigCache.get(k);
  if (s === undefined) {
    s = `L:${mStr(ax)}:${mStr(ay)}:${mStr(bx)}:${mStr(by)}`;
    if (lineSigCache.size < MAX_SIG_CACHE) {
      lineSigCache.set(k, s);
    }
  }
  return s;
}

function getDotSig(cx: number, cy: number, r: number): string {
  const k = (cx * 1024 + cy) * 1024 + r;
  let s = dotSigCache.get(k);
  if (s === undefined) {
    s = `D:${mStr(cx)}:${mStr(cy)}:${mStr(r)}`;
    if (dotSigCache.size < MAX_SIG_CACHE) {
      dotSigCache.set(k, s);
    }
  }
  return s;
}

/** Matches JS `Array.prototype.sort().join('|')` on `sigScratch[0..count-1]` using UTF-16 order without array allocs. */
function joinSortedSignatures(count: number): string {
  for (let i = 1; i < count; i++) {
    const val = sigScratch[i] as string;
    let j = i - 1;
    while (j >= 0 && (sigScratch[j] as string) > val) {
      sigScratch[j + 1] = sigScratch[j] as string;
      j--;
    }
    sigScratch[j + 1] = val;
  }
  if (count === 2) return `${sigScratch[0]}|${sigScratch[1]}`;
  if (count === 3) return `${sigScratch[0]}|${sigScratch[1]}|${sigScratch[2]}`;
  if (count === 4) return `${sigScratch[0]}|${sigScratch[1]}|${sigScratch[2]}|${sigScratch[3]}`;
  if (count === 5) {
    return `${sigScratch[0]}|${sigScratch[1]}|${sigScratch[2]}|${sigScratch[3]}|${sigScratch[4]}`;
  }
  return count === 1 ? (sigScratch[0] as string) : '';
}

/**
 * Generates a complete, mutually distinct 24-glyph builder alphabet via the zero-import WASM kernel,
 * returning `null` if WebAssembly is unavailable or disabled so callers can fall back to TS cleanly.
 */
export function generateCultureGlyphsWasm(
  cultureSeed: number,
  styleFamily: BuilderStyleFamily,
): Readonly<Record<LoreConceptId, BuilderGlyph>> | null {
  const rt = getRuntime();
  if (!rt) return null;

  const styleCode = STYLE_MAP[styleFamily] ?? 0;
  rt.exports.generateCultureGlyphs(cultureSeed >>> 0, styleCode);

  const outI32 = rt.outI32;
  const out: Partial<Record<LoreConceptId, BuilderGlyph>> = {};

  for (let i = 0; i < 24; i++) {
    const concept = LORE_CONCEPT_IDS[i] as LoreConceptId;
    const symmetry = CONCEPT_SYMMETRY_LIST[i] as GlyphSymmetry;
    const base = i << 5; // i * 32 ints (128 bytes)
    const count = outI32[base] ?? 0;
    const strokes: GlyphStroke[] = new Array(count);

    for (let k = 0; k < count; k++) {
      const s = base + 2 + k * 6;
      const kind = outI32[s] ?? 0;
      const m0 = outI32[s + 1] ?? 0;
      const m1 = outI32[s + 2] ?? 0;
      const m2 = outI32[s + 3] ?? 0;

      if (kind === 0) {
        const m3 = outI32[s + 4] ?? 0;
        strokes[k] = {
          kind: 'line',
          x1: mVal(m0),
          y1: mVal(m1),
          x2: mVal(m2),
          y2: mVal(m3),
        };
        const forward = m0 < m2 || (m0 === m2 && m1 <= m3);
        const ax = forward ? m0 : m2;
        const ay = forward ? m1 : m3;
        const bx = forward ? m2 : m0;
        const by = forward ? m3 : m1;
        sigScratch[k] = getLineSig(ax, ay, bx, by);
      } else if (kind === 1) {
        const m3 = outI32[s + 4] ?? 0;
        const m4 = outI32[s + 5] ?? 0;
        strokes[k] = {
          kind: 'arc',
          cx: mVal(m0),
          cy: mVal(m1),
          r: mVal(m2),
          startRad: mVal(m3),
          endRad: mVal(m4),
        };
        sigScratch[k] = `A:${mStr(m0)}:${mStr(m1)}:${mStr(m2)}:${mStr(m3)}:${mStr(m4)}`;
      } else {
        strokes[k] = {
          kind: 'dot',
          cx: mVal(m0),
          cy: mVal(m1),
          r: mVal(m2),
        };
        sigScratch[k] = getDotSig(m0, m1, m2);
      }
    }

    const signature = joinSortedSignatures(count);
    out[concept] = { concept, strokes, symmetry, signature };
  }

  return out as Readonly<Record<LoreConceptId, BuilderGlyph>>;
}

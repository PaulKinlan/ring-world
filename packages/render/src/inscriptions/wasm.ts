// Lazy synchronous WebAssembly runtime & TS fallback bridge for `@arcward/render` glyph atlas
// rasterization (`packages/render/src/inscriptions/wasm.ts`, #1840).
//
// `atlas-kernel.wasm` is 2,381 bytes (<= 4,096 B) with zero external imports and Fixed-Width v128
// SIMD so `new WebAssembly.Module` compiles synchronously on main threads, Web Workers, and Node.
// Environments blocking runtime Wasm compilation (e.g. Cloudflare Workers / CSP) fall back safely.
import {
  type BuilderGlyph,
  GLYPH_ATLAS_HEIGHT,
  GLYPH_ATLAS_WIDTH,
  type GlyphStroke,
  LORE_CONCEPT_IDS,
  type LoreConceptId,
} from './types.ts';
import { ATLAS_KERNEL_WASM_B64 } from './wasm/bytes.ts';

export const ATLAS_WASM_MAX_STROKES = 800;

const CELL_OFFSET_I32 = 0; // byte 0..95 -> i32[0..23]
const CELL_COUNT_I32 = 96 >>> 2; // byte 96..191 -> i32[24..47]
const CELL_UY0_BASE = 192; // byte 192..215 -> u8[24]
const CELL_UY1_BASE = 216; // byte 216..239 -> u8[24]
const STROKES_BYTE_BASE = 256;
const STROKE_STRIDE_BYTES = 40; // 10 * f32
const STROKE_STRIDE_F32 = 10;
const OUT_BYTE_BASE = 65536;
const ATLAS_BYTES = GLYPH_ATLAS_WIDTH * GLYPH_ATLAS_HEIGHT; // 393,216 B
const TAU = Math.PI * 2;
const STROKE_HALF_WIDTH_UV = 0.032;
const CELL_PX = 128;

interface AtlasKernelExports {
  readonly mem: WebAssembly.Memory;
  rasterizeAtlas(): void;
}

interface AtlasWasmRuntime {
  readonly exports: AtlasKernelExports;
  readonly u8: Uint8Array;
  readonly i32: Int32Array;
  readonly f32: Float32Array;
}

const INSCRIPTIONS_IDLE_RELEASE_MS = 250;

let cachedModule: WebAssembly.Module | null | undefined;
let cachedRuntime: AtlasWasmRuntime | null | undefined;
let idleReleaseTimer: ReturnType<typeof setTimeout> | null = null;
let forceTsFallback = false;

function clearInscriptionsIdleTimer(): void {
  if (idleReleaseTimer !== null) {
    clearTimeout(idleReleaseTimer);
    idleReleaseTimer = null;
  }
}

/** Releases the 8-page linear WASM instance while keeping the compiled Module cached. */
export function disposeInscriptionsWasmInstance(): void {
  clearInscriptionsIdleTimer();
  cachedRuntime = undefined;
}

function scheduleInscriptionsIdleRelease(): void {
  clearInscriptionsIdleTimer();
  if (typeof setTimeout !== 'function') return;
  const timer = setTimeout(() => {
    idleReleaseTimer = null;
    cachedRuntime = undefined;
  }, INSCRIPTIONS_IDLE_RELEASE_MS);
  if (typeof timer === 'object' && timer !== null && 'unref' in timer) {
    (timer as { unref?: () => void }).unref?.();
  }
  idleReleaseTimer = timer;
}

export function setForceAtlasWasmFallback(fallback: boolean): void {
  forceTsFallback = fallback;
}

function getAtlasModule(): WebAssembly.Module | null {
  if (forceTsFallback) return null;
  if (cachedModule !== undefined) return cachedModule;
  if (typeof WebAssembly !== 'object' || typeof atob !== 'function') {
    cachedModule = null;
    return null;
  }
  try {
    cachedModule = new WebAssembly.Module(decodeBase64(ATLAS_KERNEL_WASM_B64));
    return cachedModule;
  } catch {
    cachedModule = null;
    return null;
  }
}

export function hasAtlasWasmRuntime(): boolean {
  return getAtlasModule() !== null;
}

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function getRuntime(): AtlasWasmRuntime | null {
  if (forceTsFallback) return null;
  if (cachedRuntime !== undefined) {
    if (cachedRuntime !== null) scheduleInscriptionsIdleRelease();
    return cachedRuntime;
  }
  const mod = getAtlasModule();
  if (!mod) return null;
  try {
    const inst = new WebAssembly.Instance(mod);
    const exp = inst.exports as unknown as AtlasKernelExports;
    if (!exp.mem || typeof exp.rasterizeAtlas !== 'function') {
      cachedRuntime = null;
      return null;
    }
    const buf = exp.mem.buffer;
    cachedRuntime = {
      exports: exp,
      u8: new Uint8Array(buf),
      i32: new Int32Array(buf),
      f32: new Float32Array(buf),
    };
    scheduleInscriptionsIdleRelease();
    return cachedRuntime;
  } catch {
    cachedRuntime = null;
    return null;
  }
}

function wrapAngle02Pi(rad: number): number {
  const m = rad % TAU;
  return m < 0 ? m + TAU : m;
}

function clampCellRow(y: number): number {
  return y < 0 ? 0 : Math.min(y, CELL_PX - 1);
}

function packStrokeIntoF32(f32: Float32Array, fIdx: number, stroke: GlyphStroke): number {
  if (stroke.kind === 'dot') {
    const r = Number.isFinite(stroke.r) ? Math.max(0.035, stroke.r) : 0.045;
    const margin = r + 0.067;
    f32[fIdx + 0] = 0;
    f32[fIdx + 1] = stroke.cx;
    f32[fIdx + 2] = stroke.cy;
    f32[fIdx + 3] = r;
    f32[fIdx + 4] = margin;
    const y0 = Math.floor((stroke.cy - margin) * CELL_PX) - 1;
    const y1 = Math.floor((stroke.cy + margin) * CELL_PX) + 1;
    if (y1 < 0 || y0 >= CELL_PX) return -1;
    return clampCellRow(y0) | (clampCellRow(y1) << 8);
  }
  if (stroke.kind === 'arc') {
    const r = Number.isFinite(stroke.r) ? Math.max(0.04, stroke.r) : 0.2;
    const margin = r + 0.1;
    const span = Math.abs(stroke.endRad - stroke.startRad);
    const isFull = span >= TAU - 1e-4;
    f32[fIdx + 0] = 2;
    f32[fIdx + 1] = stroke.cx;
    f32[fIdx + 2] = stroke.cy;
    f32[fIdx + 3] = r;
    if (isFull) {
      f32[fIdx + 4] = 0;
      f32[fIdx + 5] = -1;
    } else {
      f32[fIdx + 4] = wrapAngle02Pi(Math.min(stroke.startRad, stroke.endRad));
      f32[fIdx + 5] = wrapAngle02Pi(span);
      f32[fIdx + 6] = Math.cos(stroke.startRad) * r;
      f32[fIdx + 7] = Math.sin(stroke.startRad) * r;
      f32[fIdx + 8] = Math.cos(stroke.endRad) * r;
      f32[fIdx + 9] = Math.sin(stroke.endRad) * r;
    }
    const y0 = Math.floor((stroke.cy - margin) * CELL_PX) - 1;
    const y1 = Math.floor((stroke.cy + margin) * CELL_PX) + 1;
    if (y1 < 0 || y0 >= CELL_PX) return -1;
    return clampCellRow(y0) | (clampCellRow(y1) << 8);
  }
  const vx = stroke.x2 - stroke.x1;
  const vy = stroke.y2 - stroke.y1;
  const lenSq = vx * vx + vy * vy;
  f32[fIdx + 0] = 1;
  f32[fIdx + 1] = stroke.x1;
  f32[fIdx + 2] = stroke.y1;
  f32[fIdx + 3] = vx;
  f32[fIdx + 4] = vy;
  f32[fIdx + 5] = lenSq;
  f32[fIdx + 6] = lenSq > 1e-10 ? 1 / lenSq : 0;
  f32[fIdx + 7] = Math.abs(vy) > 1e-6 ? 1 / vy : 0;
  const minY = Math.min(stroke.y1, stroke.y2) - 0.1;
  const maxY = Math.max(stroke.y1, stroke.y2) + 0.1;
  const y0 = Math.floor(minY * CELL_PX) - 1;
  const y1 = Math.floor(maxY * CELL_PX) + 1;
  if (y1 < 0 || y0 >= CELL_PX) return -1;
  return clampCellRow(y0) | (clampCellRow(y1) << 8);
}

/**
 * Executes `rasterizeAtlas` synchronously in WebAssembly when available and within stroke capacity,
 * falling back cleanly to `tsFallback`. Also exports `STROKE_HALF_WIDTH_UV` consistency.
 */
export function rasterizeGlyphAtlasIntoWasm(
  glyphs: Readonly<Record<LoreConceptId, BuilderGlyph>>,
  outBytes: Uint8Array,
  tsFallback: (g: Readonly<Record<LoreConceptId, BuilderGlyph>>, o: Uint8Array) => void,
): void {
  if (outBytes.length < ATLAS_BYTES) {
    tsFallback(glyphs, outBytes);
    return;
  }
  const rt = getRuntime();
  if (!rt) {
    tsFallback(glyphs, outBytes);
    return;
  }

  let totalStrokes = 0;
  const f32Base = STROKES_BYTE_BASE >>> 2;
  for (let idx = 0; idx < LORE_CONCEPT_IDS.length; idx++) {
    const cid = LORE_CONCEPT_IDS[idx] as LoreConceptId;
    const strokes = glyphs[cid]?.strokes;
    const count = strokes ? strokes.length : 0;
    if (totalStrokes + count > ATLAS_WASM_MAX_STROKES) {
      tsFallback(glyphs, outBytes);
      return;
    }
    rt.i32[CELL_OFFSET_I32 + idx] = STROKES_BYTE_BASE + totalStrokes * STROKE_STRIDE_BYTES;
    rt.i32[CELL_COUNT_I32 + idx] = count;
    let uy0 = CELL_PX;
    let uy1 = -1;
    if (strokes) {
      for (let s = 0; s < count; s++) {
        const stroke = strokes[s];
        if (!stroke) continue;
        const fIdx = f32Base + (totalStrokes + s) * STROKE_STRIDE_F32;
        const yr = packStrokeIntoF32(rt.f32, fIdx, stroke);
        if (yr >= 0) {
          const y0 = yr & 0xff;
          const y1 = (yr >>> 8) & 0xff;
          if (y0 < uy0) uy0 = y0;
          if (y1 > uy1) uy1 = y1;
        }
      }
    }
    rt.u8[CELL_UY0_BASE + idx] = uy0 <= uy1 ? uy0 : 255;
    rt.u8[CELL_UY1_BASE + idx] = uy0 <= uy1 ? uy1 : 0;
    totalStrokes += count;
  }

  // Keep reference aligned with SDF stroke width constant if ever validated by tooling.
  if (STROKE_HALF_WIDTH_UV <= 0) {
    tsFallback(glyphs, outBytes);
    return;
  }

  rt.exports.rasterizeAtlas();
  outBytes.set(rt.u8.subarray(OUT_BYTE_BASE, OUT_BYTE_BASE + ATLAS_BYTES));
  if (outBytes.length > ATLAS_BYTES) {
    outBytes.fill(0, ATLAS_BYTES);
  }
}

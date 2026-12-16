// Tests for <= 4,096 B zero-import WAT/WASM lore glyph kernel (`packages/worldgen/src/lore/wasm/`):
// binary size/import constraints, TS fallback parity, bit-exact JSON equality across all
// 4 style families & edge inputs, and Rule-9 constant CI timing budget via `measureBudget`.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { generateCultureGlyphs, generateCultureGlyphsTs } from '../glyphs.ts';
import { BUILDER_STYLE_FAMILIES, type BuilderStyleFamily, LORE_CONCEPT_IDS } from '../types.ts';
import { LORE_GLYPHS_KERNEL_WASM_B64 } from './bytes.ts';
import {
  disposeLoreGlyphsWasmInstance,
  getLoreGlyphsWasmModule,
  isLoreGlyphsWasmActive,
  setForceLoreGlyphsTsFallback,
} from './runtime.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));

describe('worldgen lore glyphs WAT/WASM kernel', () => {
  afterEach(() => {
    setForceLoreGlyphsTsFallback(false);
  });

  it('ships a <= 4,096 B zero-import WebAssembly module matching bytes.ts and glyphs-kernel.wasm', () => {
    const wasmFile = new Uint8Array(readFileSync(join(wasmDir, 'glyphs-kernel.wasm')));
    const b64Bytes = new Uint8Array(Buffer.from(LORE_GLYPHS_KERNEL_WASM_B64, 'base64'));
    expect(wasmFile.byteLength).toBeLessThanOrEqual(4096);
    expect(wasmFile.byteLength).toBeGreaterThan(0);
    expect(b64Bytes).toEqual(wasmFile);

    const mod = new WebAssembly.Module(wasmFile);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const exports = WebAssembly.Module.exports(mod).map((e) => e.name);
    expect(exports).toContain('memory');
    expect(exports).toContain('generateCultureGlyphs');
    expect(isLoreGlyphsWasmActive()).toBe(true);
  });

  it('matches TS fallback bit-for-bit across all 4 style families, 200 seeded cultures, and edge inputs', () => {
    for (const style of BUILDER_STYLE_FAMILIES) {
      for (let i = 0; i < 50; i++) {
        const seed = (i * 2654435761 + style.length * 131) >>> 0;
        const wasmOut = generateCultureGlyphs(seed, style);
        const tsOut = generateCultureGlyphsTs(seed, style);
        expect(wasmOut).toEqual(tsOut);
        expect(JSON.stringify(wasmOut)).toBe(JSON.stringify(tsOut));
      }
    }

    // Degenerate / edge seed & style values fall back cleanly with exact parity.
    const edgeSeeds = [0, -0, -1, Number.NaN, Number.POSITIVE_INFINITY, 12.7, 0xffff_ffff];
    for (const seed of edgeSeeds) {
      for (const style of [...BUILDER_STYLE_FAMILIES, 'unknown-style' as BuilderStyleFamily]) {
        const wasmOut = generateCultureGlyphs(seed, style);
        const tsOut = generateCultureGlyphsTs(seed, style);
        expect(wasmOut).toEqual(tsOut);
        expect(JSON.stringify(wasmOut)).toBe(JSON.stringify(tsOut));
      }
    }

    // Forced TS fallback hook routes generateCultureGlyphs transparently cleanly.
    setForceLoreGlyphsTsFallback(true);
    expect(isLoreGlyphsWasmActive()).toBe(false);
    const fallbackOut = generateCultureGlyphs(0xdead_beef, 'radial');
    setForceLoreGlyphsTsFallback(false);
    expect(generateCultureGlyphs(0xdead_beef, 'radial')).toEqual(fallbackOut);
    expect(Object.keys(fallbackOut)).toHaveLength(LORE_CONCEPT_IDS.length);
  });

  it('generates 24-glyph alphabets within Rule-9 constant CPU budget', async () => {
    // Warm up caches across styles.
    for (const s of BUILDER_STYLE_FAMILIES) {
      generateCultureGlyphs(42, s);
      generateCultureGlyphsTs(42, s);
    }

    const ITERS = 50;
    const wasmM = await measureBudget(
      () => {
        for (let i = 0; i < ITERS; i++) generateCultureGlyphs(i, 'monolith');
      },
      { rounds: 4, warmups: 1, pauseMs: 5 },
    );

    setForceLoreGlyphsTsFallback(true);
    const tsM = await measureBudget(
      () => {
        for (let i = 0; i < ITERS; i++) generateCultureGlyphs(i, 'monolith');
      },
      { rounds: 4, warmups: 1, pauseMs: 5 },
    );
    setForceLoreGlyphsTsFallback(false);

    const wasmUs = (wasmM.normalisedMs / ITERS) * 1000;
    const tsUs = (tsM.normalisedMs / ITERS) * 1000;
    const speedup = tsUs / Math.max(0.001, wasmUs);
    console.info(
      `[worldgen-lore-wasm] generateCultureGlyphs: wasm=${wasmUs.toFixed(2)} us, ts=${tsUs.toFixed(2)} us (${speedup.toFixed(2)}x, factor=${wasmM.runnerFactor.toFixed(2)})`,
    );

    // Real budget <= 200 us/alphabet (0.20 ms); Rule-9 10x CI limit = 2.0 ms/alphabet.
    expect(wasmM.normalisedMs / ITERS).toBeLessThan(2.0);
    expect(tsUs).toBeGreaterThan(0);
  });

  it('uses fixed-width SIMD (v128 > 0, relaxed == 0) and releases/re-instantiates idle instance', () => {
    const wat = readFileSync(join(wasmDir, 'glyphs-kernel.wat'), 'utf8');
    const v128Ops = wat.match(/\b(?:v128|i32x4|i64x2|f32x4|f64x2)\.[a-z0-9_]+/g) ?? [];
    const relaxedOps = wat.match(/\b[a-z0-9_]+\.relaxed_[a-z0-9_]+/g) ?? [];
    expect(v128Ops.length).toBeGreaterThan(0);
    expect(relaxedOps.length).toBe(0);

    vi.useFakeTimers();
    try {
      disposeLoreGlyphsWasmInstance();
      const mod = getLoreGlyphsWasmModule();
      expect(mod).not.toBeNull();
      const OrigInstance = WebAssembly.Instance;
      let instCount = 0;
      const spy = vi.spyOn(WebAssembly, 'Instance').mockImplementation(function MockInstance(
        m: WebAssembly.Module,
        imports?: WebAssembly.Imports,
      ) {
        if (m === mod) instCount++;
        return new OrigInstance(m, imports);
      } as unknown as typeof WebAssembly.Instance);
      try {
        const a = generateCultureGlyphs(777, 'monolith');
        expect(instCount).toBe(1);
        vi.advanceTimersByTime(500);
        const b = generateCultureGlyphs(777, 'monolith');
        expect(instCount).toBe(1);
        expect(b).toEqual(a);
        vi.advanceTimersByTime(1000);
        const c = generateCultureGlyphs(777, 'monolith');
        expect(instCount).toBe(2);
        expect(c).toEqual(a);
      } finally {
        spy.mockRestore();
      }
    } finally {
      vi.useRealTimers();
      disposeLoreGlyphsWasmInstance();
    }
  });
});

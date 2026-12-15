// WAT/WASM parity, binary size/imports, workerd TS fallback & measureBudget tests (#1840).
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildFallbackGlyphScript,
  rasterizeGlyphAtlasInto,
  rasterizeGlyphAtlasIntoTs,
} from './atlas.ts';
import {
  type BuilderGlyph,
  type BuilderStyleFamily,
  GLYPH_ATLAS_HEIGHT,
  GLYPH_ATLAS_WIDTH,
  type GlyphStroke,
  LORE_CONCEPT_IDS,
  type LoreConceptId,
} from './types.ts';
import { ATLAS_KERNEL_WASM_B64 } from './wasm/bytes.ts';
import {
  ATLAS_WASM_MAX_STROKES,
  disposeInscriptionsWasmInstance,
  hasAtlasWasmRuntime,
  setForceAtlasWasmFallback,
} from './wasm.ts';

const wasmPath = join(dirname(fileURLToPath(import.meta.url)), 'wasm', 'atlas-kernel.wasm');
const watPath = join(dirname(fileURLToPath(import.meta.url)), 'wasm', 'atlas-kernel.wat');

describe('render/inscriptions WAT/WASM SDF atlas kernel (#1840)', () => {
  afterEach(() => {
    setForceAtlasWasmFallback(false);
  });

  it('keeps binary strictly <= 4,096 B, Fixed-Width v128 SIMD only, zero external imports, and byte-exact bytes.ts', () => {
    const watCode = readFileSync(watPath, 'utf8');
    expect(watCode).toContain('f32x4.');
    expect(watCode).toContain('i8x16.narrow_i16x8_u');
    expect(watCode).not.toContain('relaxed_');

    const fileBytes = new Uint8Array(readFileSync(wasmPath));
    expect(fileBytes.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.validate(fileBytes)).toBe(true);

    const decoded = new Uint8Array(Buffer.from(ATLAS_KERNEL_WASM_B64, 'base64'));
    expect(Buffer.compare(fileBytes, decoded)).toBe(0);

    const mod = new WebAssembly.Module(fileBytes);
    expect(WebAssembly.Module.imports(mod)).toHaveLength(0);
    expect(hasAtlasWasmRuntime()).toBe(true);
  });

  it('matches TS reference <= 1 LSB across all 4 builder style families and arbitrary edge strokes', () => {
    const wasmBytes = new Uint8Array(GLYPH_ATLAS_WIDTH * GLYPH_ATLAS_HEIGHT);
    const tsBytes = new Uint8Array(GLYPH_ATLAS_WIDTH * GLYPH_ATLAS_HEIGHT);

    // Search deterministic seeds covering all 4 BUILDER_STYLE_FAMILIES ('monolith', 'lattice', 'terraced', 'radial').
    const seenFamilies = new Set<BuilderStyleFamily>();
    for (let s = 0n; s < 16n && seenFamilies.size < 4; s++) {
      const script = buildFallbackGlyphScript(s + 100n);
      seenFamilies.add(script.styleFamily);

      setForceAtlasWasmFallback(false);
      rasterizeGlyphAtlasInto(script.glyphs, wasmBytes);
      rasterizeGlyphAtlasIntoTs(script.glyphs, tsBytes);

      let maxDiff = 0;
      for (let i = 0; i < wasmBytes.length; i++) {
        const diff = Math.abs((wasmBytes[i] ?? 0) - (tsBytes[i] ?? 0));
        if (diff > maxDiff) maxDiff = diff;
      }
      expect(maxDiff).toBeLessThanOrEqual(1);
    }
    expect(seenFamilies.size).toBe(4);

    // Arbitrary edge-case glyph strokes: degenerate line, full circle arc, wrap-around negative arc, small dot.
    const edgeGlyphs = {} as Record<LoreConceptId, BuilderGlyph>;
    for (let i = 0; i < LORE_CONCEPT_IDS.length; i++) {
      const cid = LORE_CONCEPT_IDS[i] as LoreConceptId;
      let strokes: GlyphStroke[] = [];
      if (i === 0) {
        strokes = [
          { kind: 'line', x1: 0.5, y1: 0.5, x2: 0.5, y2: 0.5 }, // zero-length degenerate segment
          { kind: 'line', x1: 0.15, y1: 0.25, x2: 0.85, y2: 0.75 },
          { kind: 'dot', cx: 0.2, cy: 0.8, r: 0.01 }, // clamped below 0.035
        ];
      } else if (i === 1) {
        strokes = [
          { kind: 'arc', cx: 0.5, cy: 0.5, r: 0.28, startRad: 0, endRad: Math.PI * 2 }, // full circle
          { kind: 'arc', cx: 0.5, cy: 0.5, r: 0.16, startRad: -1.1, endRad: 0.8 }, // wraps across 0
        ];
      } else if (i === 2) {
        strokes = [{ kind: 'arc', cx: 0.5, cy: 0.5, r: 0.22, startRad: 4.9, endRad: 1.4 }];
      } else if (i === 3) {
        // Off-cell strokes (completely outside [0, 1] AABB) + edge-clipping partial arc (#6115).
        strokes = [
          { kind: 'dot', cx: -0.4, cy: 0.5, r: 0.05 },
          { kind: 'dot', cx: 1.4, cy: 1.4, r: 0.05 },
          { kind: 'line', x1: -0.5, y1: -0.5, x2: -0.2, y2: -0.2 },
          { kind: 'arc', cx: 1.5, cy: 0.5, r: 0.2, startRad: 0, endRad: 2.0 },
          { kind: 'arc', cx: 0.04, cy: 0.96, r: 0.22, startRad: -0.8, endRad: 0.9 },
        ];
      } else if (i === 4) {
        // Completely off-cell glyph only: AABB must reject all strokes cleanly leaving 0s.
        strokes = [{ kind: 'dot', cx: 1.6, cy: -0.3, r: 0.06 }];
      }
      edgeGlyphs[cid] = { concept: cid, strokes };
    }

    setForceAtlasWasmFallback(false);
    rasterizeGlyphAtlasInto(edgeGlyphs, wasmBytes);
    rasterizeGlyphAtlasIntoTs(edgeGlyphs, tsBytes);
    let edgeMaxDiff = 0;
    for (let i = 0; i < wasmBytes.length; i++) {
      const diff = Math.abs((wasmBytes[i] ?? 0) - (tsBytes[i] ?? 0));
      if (diff > edgeMaxDiff) edgeMaxDiff = diff;
    }
    expect(edgeMaxDiff).toBeLessThanOrEqual(1);
  });

  it('falls back transparently to TS when fallback is forced or > ATLAS_WASM_MAX_STROKES strokes', () => {
    const script = buildFallbackGlyphScript(42n);
    const a = new Uint8Array(GLYPH_ATLAS_WIDTH * GLYPH_ATLAS_HEIGHT + 16);
    const b = new Uint8Array(GLYPH_ATLAS_WIDTH * GLYPH_ATLAS_HEIGHT + 16);

    setForceAtlasWasmFallback(true);
    rasterizeGlyphAtlasInto(script.glyphs, a);
    rasterizeGlyphAtlasIntoTs(script.glyphs, b);
    expect(a).toEqual(b);
    setForceAtlasWasmFallback(false);

    // Oversized buffer tail must stay zeroed after WASM write.
    rasterizeGlyphAtlasInto(script.glyphs, a);
    for (let i = GLYPH_ATLAS_WIDTH * GLYPH_ATLAS_HEIGHT; i < a.length; i++) {
      expect(a[i]).toBe(0);
    }

    // Overflow (> ATLAS_WASM_MAX_STROKES) falls back cleanly to TS.
    const heavyGlyphs = {} as Record<LoreConceptId, BuilderGlyph>;
    const manyDots: GlyphStroke[] = [];
    for (let k = 0; k < ATLAS_WASM_MAX_STROKES + 8; k++) {
      manyDots.push({ kind: 'dot', cx: 0.5, cy: 0.5, r: 0.04 });
    }
    for (let i = 0; i < LORE_CONCEPT_IDS.length; i++) {
      const cid = LORE_CONCEPT_IDS[i] as LoreConceptId;
      heavyGlyphs[cid] = { concept: cid, strokes: i === 0 ? manyDots : [] };
    }
    const heavyOut = new Uint8Array(GLYPH_ATLAS_WIDTH * GLYPH_ATLAS_HEIGHT);
    const heavyTs = new Uint8Array(GLYPH_ATLAS_WIDTH * GLYPH_ATLAS_HEIGHT);
    rasterizeGlyphAtlasInto(heavyGlyphs, heavyOut);
    rasterizeGlyphAtlasIntoTs(heavyGlyphs, heavyTs);
    expect(heavyOut).toEqual(heavyTs);
  });

  it('meets Rule-9 SDF atlas rasterization CPU ceiling via measureBudget', async () => {
    const script = buildFallbackGlyphScript(0xdecafn);
    const out = new Uint8Array(GLYPH_ATLAS_WIDTH * GLYPH_ATLAS_HEIGHT);

    const stats = await measureBudget(
      () => {
        rasterizeGlyphAtlasInto(script.glyphs, out);
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );
    console.info(
      `[inscriptions-wasm] 768x512 atlas norm=${stats.normalisedMs.toFixed(2)} ms (raw=${stats.ms.toFixed(2)} ms, factor=${stats.runnerFactor.toFixed(2)}, real budget 8 ms)`,
    );
    // Real budget: <= 8.0 ms; 10x Rule-9 CI ceiling.
    expect(stats.normalisedMs).toBeLessThan(80);
  });

  it('bounds WASM memory to 8 pages and matches bit-for-bit after dispose/re-instantiation', () => {
    const fileBytes = new Uint8Array(readFileSync(wasmPath));
    const inst = new WebAssembly.Instance(new WebAssembly.Module(fileBytes));
    const mem = inst.exports.mem as WebAssembly.Memory;
    expect(mem.buffer.byteLength).toBe(8 * 65536);
    expect(() => mem.grow(1)).toThrow(RangeError);

    const script = buildFallbackGlyphScript(99n);
    const out1 = new Uint8Array(GLYPH_ATLAS_WIDTH * GLYPH_ATLAS_HEIGHT);
    const out2 = new Uint8Array(GLYPH_ATLAS_WIDTH * GLYPH_ATLAS_HEIGHT);

    rasterizeGlyphAtlasInto(script.glyphs, out1);
    disposeInscriptionsWasmInstance();
    expect(hasAtlasWasmRuntime()).toBe(true);

    rasterizeGlyphAtlasInto(script.glyphs, out2);
    expect(out2).toEqual(out1);
  });

  it('matches unoptimized scalar point-distance oracle 0-LSB (TS) and <=1-LSB (WASM) across styles & edge cases (#6683)', () => {
    const wrap02Pi = (rad: number) => {
      const m = rad % (Math.PI * 2);
      return m < 0 ? m + Math.PI * 2 : m;
    };
    const scalarStrokeDist = (px: number, py: number, st: GlyphStroke): number => {
      if (st.kind === 'dot') {
        const r = Number.isFinite(st.r) ? Math.max(0.035, st.r) : 0.045;
        return Math.hypot(px - st.cx, py - st.cy) - r;
      }
      if (st.kind === 'arc') {
        const r = Number.isFinite(st.r) ? Math.max(0.04, st.r) : 0.2;
        const span = Math.abs(st.endRad - st.startRad);
        if (span >= Math.PI * 2 - 1e-4) {
          return Math.abs(Math.hypot(px - st.cx, py - st.cy) - r) - 0.032;
        }
        const s = wrap02Pi(Math.min(st.startRad, st.endRad));
        const len = wrap02Pi(span);
        const dx = px - st.cx;
        const dy = py - st.cy;
        const rel = wrap02Pi(wrap02Pi(Math.atan2(dy, dx)) - s);
        const arcD =
          rel <= len
            ? Math.abs(Math.hypot(dx, dy) - r)
            : Math.min(
                Math.hypot(
                  px - (st.cx + Math.cos(st.startRad) * r),
                  py - (st.cy + Math.sin(st.startRad) * r),
                ),
                Math.hypot(
                  px - (st.cx + Math.cos(st.endRad) * r),
                  py - (st.cy + Math.sin(st.endRad) * r),
                ),
              );
        return arcD - 0.032;
      }
      const vx = st.x2 - st.x1;
      const vy = st.y2 - st.y1;
      const lenSq = vx * vx + vy * vy;
      const segD =
        lenSq <= 1e-10
          ? Math.hypot(px - st.x1, py - st.y1)
          : (() => {
              const t = Math.max(0, Math.min(1, ((px - st.x1) * vx + (py - st.y1) * vy) / lenSq));
              return Math.hypot(px - (st.x1 + vx * t), py - (st.y1 + vy * t));
            })();
      return segD - 0.032;
    };

    const script = buildFallbackGlyphScript(42n);
    // Include single-corner (0,0) dot, horizontal/vertical lines, diagonal, and tight partial arc.
    const cornerId = LORE_CONCEPT_IDS[0] as LoreConceptId;
    const testGlyphs: Record<LoreConceptId, BuilderGlyph> = {
      ...script.glyphs,
      [cornerId]: {
        concept: cornerId,
        strokes: [
          { kind: 'dot', cx: 0.002, cy: 0.002, r: 0.035 },
          { kind: 'line', x1: 0.16, y1: 0.5, x2: 0.84, y2: 0.5 },
          { kind: 'line', x1: 0.2, y1: 0.2, x2: 0.8, y2: 0.8 },
          { kind: 'arc', cx: 0.5, cy: 0.5, r: 0.24, startRad: 0.3, endRad: 3.9 },
        ],
      },
    };

    const oracle = new Uint8Array(GLYPH_ATLAS_WIDTH * GLYPH_ATLAS_HEIGHT);
    const tsOut = new Uint8Array(GLYPH_ATLAS_WIDTH * GLYPH_ATLAS_HEIGHT);
    const wasmOut = new Uint8Array(GLYPH_ATLAS_WIDTH * GLYPH_ATLAS_HEIGHT);

    for (let idx = 0; idx < LORE_CONCEPT_IDS.length; idx++) {
      const cid = LORE_CONCEPT_IDS[idx] as LoreConceptId;
      const strokes = testGlyphs[cid]?.strokes ?? [];
      if (strokes.length === 0) continue;
      const ox = (idx % 6) * 128;
      const oy = Math.floor(idx / 6) * 128;
      for (let y = 0; y < 128; y++) {
        const py = (y + 0.5) / 128;
        const rowOff = (oy + y) * GLYPH_ATLAS_WIDTH + ox;
        for (let x = 0; x < 128; x++) {
          const px = (x + 0.5) / 128;
          let minD = 1.0;
          for (let s = 0; s < strokes.length; s++) {
            const d = scalarStrokeDist(px, py, strokes[s] as GlyphStroke);
            if (d < minD) minD = d;
          }
          const q = Math.round(128 - (minD / 0.065) * 127);
          oracle[rowOff + x] = Math.max(0, Math.min(255, q));
        }
      }
    }

    rasterizeGlyphAtlasIntoTs(testGlyphs, tsOut);
    setForceAtlasWasmFallback(false);
    rasterizeGlyphAtlasInto(testGlyphs, wasmOut);

    let maxTsDiff = 0;
    let maxWasmDiff = 0;
    for (let i = 0; i < oracle.length; i++) {
      const td = Math.abs((tsOut[i] ?? 0) - (oracle[i] ?? 0));
      const wd = Math.abs((wasmOut[i] ?? 0) - (oracle[i] ?? 0));
      if (td > maxTsDiff) maxTsDiff = td;
      if (wd > maxWasmDiff) maxWasmDiff = wd;
    }
    expect(maxTsDiff).toBe(0);
    expect(maxWasmDiff).toBeLessThanOrEqual(1);
  });
});

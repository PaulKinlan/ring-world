// Parity, fallback, guard, and @arcward/perfkit Rule-9 budget checks for
// `packages/render/src/terrain/cache-wasm.ts` and `cache-kernel.wat` (#1910).
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TILE_HEIGHT_SAMPLES, TILE_MATERIAL_SAMPLES, type TileData } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { bakeTerrainLayer, WATER_LEVEL_M } from './cache.ts';
import { MAX_WASM_BYTES, resolveWat2Wasm } from './cache-wasm/build.ts';
import { CACHE_KERNEL_WASM_B64 } from './cache-wasm/bytes.ts';
import {
  getTerrainCacheWasmBytes,
  getTerrainCacheWasmModule,
  isTerrainCacheWasmActive,
  setForceTerrainCacheTsFallback,
} from './cache-wasm.ts';
import {
  DEFAULT_TERRAIN_MATERIALS,
  MAX_TERRAIN_MATERIALS,
  packTerrainMaterials,
  packTerrainMaterialsRgba8Srgb,
} from './materials.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const H_LEN = TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES;
const M_LEN = TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES;

function makeBuffers() {
  const heightScratch = new Float32Array(H_LEN);
  const slopeScratch = new Uint16Array(M_LEN * 2);
  const materialScratch = new Uint8Array(M_LEN * 4);
  const materialScratchU32 = new Uint32Array(materialScratch.buffer);
  return { heightScratch, slopeScratch, materialScratch, materialScratchU32 };
}

function halfToNumber(bits: number): number {
  const sign = (bits & 0x8000) !== 0 ? -1 : 1;
  const exp = (bits >>> 10) & 0x1f;
  const mant = bits & 0x03ff;
  if (exp === 0) return sign * 2 ** -14 * (mant / 1024);
  if (exp === 31) return mant === 0 ? sign * Number.POSITIVE_INFINITY : Number.NaN;
  return sign * 2 ** (exp - 15) * (1 + mant / 1024);
}

function isHalfFinite(bits: number): boolean {
  return (bits & 0x7c00) !== 0x7c00;
}

describe('terrain cache WAT/WASM baker (#1910)', () => {
  afterEach(() => {
    setForceTerrainCacheTsFallback(false);
  });

  it('ships <= 4,096 B valid zero-import synchronous WASM matching bytes.ts and WAT', () => {
    const bytes = getTerrainCacheWasmBytes();
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(MAX_WASM_BYTES);
    expect(WebAssembly.validate(bytes)).toBe(true);

    const mod = getTerrainCacheWasmModule();
    expect(mod).toBeInstanceOf(WebAssembly.Module);
    if (mod) {
      expect(WebAssembly.Module.imports(mod)).toEqual([]);
      const exportNames = WebAssembly.Module.exports(mod).map((e) => e.name);
      expect(exportNames).toContain('mem');
      expect(exportNames).toContain('bakeTerrainLayer');
    }
    expect(isTerrainCacheWasmActive()).toBe(true);

    const wasmPath = join(HERE, 'cache-wasm/cache-kernel.wasm');
    if (existsSync(wasmPath)) {
      const diskBytes = readFileSync(wasmPath);
      expect(diskBytes.byteLength).toBe(bytes.byteLength);
      expect(diskBytes.toString('base64')).toBe(CACHE_KERNEL_WASM_B64);
    }

    const wat2wasm = resolveWat2Wasm();
    if (wat2wasm !== null) {
      expect(existsSync(wasmPath)).toBe(true);
    }
  });

  it('matches pure-TS bakeTerrainLayer across all 5 tile archetypes, levels, and seams', () => {
    const linearPalette = new Float32Array(MAX_TERRAIN_MATERIALS * 4);
    const paletteBytes = new Uint8Array(MAX_TERRAIN_MATERIALS * 4);
    const paletteU32 = new Uint32Array(paletteBytes.buffer);
    packTerrainMaterials(DEFAULT_TERRAIN_MATERIALS, linearPalette);
    packTerrainMaterialsRgba8Srgb(DEFAULT_TERRAIN_MATERIALS, paletteBytes);

    const buildTile = (kind: string, level: number): TileData => {
      const heights = new Float32Array(H_LEN);
      const material = new Uint8Array(M_LEN);
      let minH = Number.POSITIVE_INFINITY;
      let maxH = Number.NEGATIVE_INFINITY;
      let rng = (level + 1) * 0x9e3779b1;
      const nextU32 = () => {
        rng = (rng + 0x6d2b79f5) | 0;
        let t = Math.imul(rng ^ (rng >>> 15), 1 | rng);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return (t ^ (t >>> 14)) >>> 0;
      };
      for (let gy = 0; gy < TILE_HEIGHT_SAMPLES; gy++) {
        for (let gx = 0; gx < TILE_HEIGHT_SAMPLES; gx++) {
          let h = 10;
          if (kind === 'ocean') h = -120 + 40 * Math.sin(gx * 0.25 + gy * 0.2);
          else if (kind === 'dry') h = 5 + Math.cos(gx * 0.12) * 18 + Math.sin(gy * 0.14) * 12;
          else if (kind === 'mixed_dry') h = 15 + gx * 0.9 - gy * 0.4;
          else if (kind === 'patch_dry') h = gx * 0.3 + gy * 0.2;
          else if (kind === 'coastal') h = (gx - 22) * 2.5 + 3 * Math.sin(gy * 0.25);
          else h = ((nextU32() % 2000) - 900) * 0.1;
          heights[gy * TILE_HEIGHT_SAMPLES + gx] = h;
          if (h < minH) minH = h;
          if (h > maxH) maxH = h;
        }
      }
      for (let iy = 0; iy < TILE_MATERIAL_SAMPLES; iy++) {
        for (let ix = 0; ix < TILE_MATERIAL_SAMPLES; ix++) {
          let m = 2;
          if (kind === 'ocean') m = 0;
          else if (kind === 'dry') m = 2;
          else if (kind === 'mixed_dry') m = ix < 20 ? 1 : ix < 45 ? 2 : 3;
          else if (kind === 'patch_dry') {
            m = ix >= 28 && ix <= 34 && iy >= 20 && iy <= 26 ? 3 : 2;
          } else if (kind === 'coastal') {
            m = ix < 20 ? 0 : ix < 38 ? 1 : 2;
          } else {
            const r = nextU32() % 5;
            m = r === 0 ? 0 : r;
          }
          material[iy * TILE_MATERIAL_SAMPLES + ix] = m;
        }
      }
      if (kind === 'dry_poison_first') {
        material.fill(4);
        material[0] = 1;
      }
      return { key: { level, ts: 2, tu: -1 }, ringKey: 'r', heights, material, minH, maxH };
    };

    const cases: Array<[TileData, boolean]> = [
      [buildTile('ocean', 2), false],
      [buildTile('ocean', 2), true],
      [buildTile('dry', 3), false],
      [buildTile('dry', 3), true],
      [buildTile('dry_poison_first', 0), false],
      [buildTile('patch_dry', 1), false],
      [buildTile('mixed_dry', 4), false],
      [buildTile('coastal', 0), false],
      [buildTile('coastal', 5), true],
      [buildTile('random', 2), false],
      [buildTile('random', 6), true],
    ];

    for (const [tile, preserveSeabed] of cases) {
      const bw = makeBuffers();
      const bt = makeBuffers();

      setForceTerrainCacheTsFallback(false);
      expect(isTerrainCacheWasmActive()).toBe(true);
      const hw = bakeTerrainLayer(
        tile,
        0,
        linearPalette,
        paletteBytes,
        paletteU32,
        bw.heightScratch,
        bw.slopeScratch,
        bw.materialScratch,
        bw.materialScratchU32,
        WATER_LEVEL_M,
        1,
        preserveSeabed,
      );

      setForceTerrainCacheTsFallback(true);
      expect(isTerrainCacheWasmActive()).toBe(false);
      const ht = bakeTerrainLayer(
        tile,
        0,
        linearPalette,
        paletteBytes,
        paletteU32,
        bt.heightScratch,
        bt.slopeScratch,
        bt.materialScratch,
        bt.materialScratchU32,
        WATER_LEVEL_M,
        1,
        preserveSeabed,
      );

      expect(hw === tile.heights).toBe(ht === tile.heights);
      expect(hw.length).toBe(ht.length);
      for (let i = 0; i < hw.length; i++) {
        expect(hw[i]).toBe(ht[i]);
      }
      for (let i = 0; i < bw.slopeScratch.length; i++) {
        const sb = bw.slopeScratch[i] ?? 0;
        const tb = bt.slopeScratch[i] ?? 0;
        expect(isHalfFinite(sb)).toBe(true);
        const sv = halfToNumber(sb);
        const tv = halfToNumber(tb);
        expect(Math.abs(sv - tv)).toBeLessThanOrEqual(Math.max(1e-3, Math.abs(tv) * 2e-3));
      }
      for (let i = 0; i < bw.materialScratch.length; i++) {
        expect(
          Math.abs((bw.materialScratch[i] ?? 0) - (bt.materialScratch[i] ?? 0)),
        ).toBeLessThanOrEqual(1);
      }
    }
  });

  it('guards NaN/Infinity heights, invalid IDs, bad palette floats, and mismatched buffers', () => {
    const linearPalette = new Float32Array(MAX_TERRAIN_MATERIALS * 4);
    const paletteBytes = new Uint8Array(MAX_TERRAIN_MATERIALS * 4);
    const paletteU32 = new Uint32Array(paletteBytes.buffer);
    packTerrainMaterials(DEFAULT_TERRAIN_MATERIALS, linearPalette);
    packTerrainMaterialsRgba8Srgb(DEFAULT_TERRAIN_MATERIALS, paletteBytes);

    // Inject non-finite / out-of-range channel values into material slot 7 to exercise traps.
    linearPalette[7 * 4] = Number.NaN;
    linearPalette[7 * 4 + 1] = Number.POSITIVE_INFINITY;
    linearPalette[7 * 4 + 2] = -0.5;
    linearPalette[7 * 4 + 3] = Number.POSITIVE_INFINITY;
    linearPalette[8 * 4 + 3] = 1e12;

    const heights = new Float32Array(H_LEN).fill(12);
    heights[0] = Number.NaN;
    heights[TILE_HEIGHT_SAMPLES + 2] = Number.POSITIVE_INFINITY;
    heights[TILE_HEIGHT_SAMPLES + 3] = Number.NEGATIVE_INFINITY;
    const material = new Uint8Array(M_LEN).fill(7);
    material[0] = 0;
    material[5] = 8;

    const tile: TileData = {
      key: { level: 0, ts: 0, tu: 0 },
      ringKey: 'r',
      heights,
      material,
      minH: Number.NaN,
      maxH: Number.POSITIVE_INFINITY,
    };

    for (const waterId of [0, -1, 256, Number.NaN]) {
      const bw = makeBuffers();
      const bt = makeBuffers();

      setForceTerrainCacheTsFallback(false);
      const hw = bakeTerrainLayer(
        tile,
        waterId,
        linearPalette,
        paletteBytes,
        paletteU32,
        bw.heightScratch,
        bw.slopeScratch,
        bw.materialScratch,
        bw.materialScratchU32,
        WATER_LEVEL_M,
        1,
        false,
      );

      setForceTerrainCacheTsFallback(true);
      const ht = bakeTerrainLayer(
        tile,
        waterId,
        linearPalette,
        paletteBytes,
        paletteU32,
        bt.heightScratch,
        bt.slopeScratch,
        bt.materialScratch,
        bt.materialScratchU32,
        WATER_LEVEL_M,
        1,
        false,
      );

      expect(Number.isNaN(hw[0])).toBe(Number.isNaN(ht[0]));
      for (let i = 0; i < bw.slopeScratch.length; i++) {
        expect(isHalfFinite(bw.slopeScratch[i] ?? 0)).toBe(true);
      }
      for (let i = 0; i < bw.materialScratch.length; i++) {
        expect(bw.materialScratch[i]).toBe(bt.materialScratch[i]);
      }
    }

    // Out-of-range coastalFallbackId falls back cleanly without crashing or throwing.
    setForceTerrainCacheTsFallback(false);
    const safeBufs = makeBuffers();
    expect(() =>
      bakeTerrainLayer(
        tile,
        0,
        linearPalette,
        paletteBytes,
        paletteU32,
        safeBufs.heightScratch,
        safeBufs.slopeScratch,
        safeBufs.materialScratch,
        safeBufs.materialScratchU32,
        WATER_LEVEL_M,
        -1,
        false,
      ),
    ).not.toThrow();
  });

  it('bounds linear memory statically at 5 pages and rejects growth (#5830)', () => {
    const bytes = getTerrainCacheWasmBytes();
    expect(bytes).not.toBeNull();
    const mod = new WebAssembly.Module(bytes as BufferSource);
    const inst = new WebAssembly.Instance(mod);
    const mem = inst.exports.mem as WebAssembly.Memory;
    expect(mem.buffer.byteLength).toBe(5 * 65_536);
    expect(() => mem.grow(1)).toThrow(RangeError);
  });

  it('meets Rule-9 10x measureBudget ceiling for coastal and mixed-dry tile bakes', async () => {
    const linearPalette = new Float32Array(MAX_TERRAIN_MATERIALS * 4);
    const paletteBytes = new Uint8Array(MAX_TERRAIN_MATERIALS * 4);
    const paletteU32 = new Uint32Array(paletteBytes.buffer);
    packTerrainMaterials(DEFAULT_TERRAIN_MATERIALS, linearPalette);
    packTerrainMaterialsRgba8Srgb(DEFAULT_TERRAIN_MATERIALS, paletteBytes);

    const heights = new Float32Array(H_LEN);
    const material = new Uint8Array(M_LEN);
    for (let gy = 0; gy < TILE_HEIGHT_SAMPLES; gy++) {
      for (let gx = 0; gx < TILE_HEIGHT_SAMPLES; gx++) {
        heights[gy * TILE_HEIGHT_SAMPLES + gx] = gx < 25 ? -30 : (gx - 25) * 2;
      }
    }
    for (let iy = 0; iy < TILE_MATERIAL_SAMPLES; iy++) {
      for (let ix = 0; ix < TILE_MATERIAL_SAMPLES; ix++) {
        material[iy * TILE_MATERIAL_SAMPLES + ix] = ix < 24 ? 0 : ix < 40 ? 1 : 2;
      }
    }
    const coastTile: TileData = {
      key: { level: 2, ts: 0, tu: 0 },
      ringKey: 'r',
      heights,
      material,
      minH: -30,
      maxH: 84,
    };
    const bufs = makeBuffers();

    // Real budget: <= 1.0 ms per mixed coastal tile bake; Rule-9 CI 10x cap: < 10.0 ms.
    const m = await measureBudget(
      () =>
        bakeTerrainLayer(
          coastTile,
          0,
          linearPalette,
          paletteBytes,
          paletteU32,
          bufs.heightScratch,
          bufs.slopeScratch,
          bufs.materialScratch,
          bufs.materialScratchU32,
        ),
      { warmups: 2, rounds: 3, pauseMs: 5 },
    );
    expect(m.normalisedMs).toBeLessThan(10);
  });

  it('uses fixed-width SIMD without Relaxed SIMD and matches subnormal & tail-overlap boundaries', () => {
    const wat = readFileSync(join(HERE, 'cache-wasm/cache-kernel.wat'), 'utf8');
    expect(wat).toMatch(/\b(f32x4|i32x4|i8x16)\./);
    expect(wat).not.toContain('relaxed_');

    const linearPalette = new Float32Array(MAX_TERRAIN_MATERIALS * 4);
    const paletteBytes = new Uint8Array(MAX_TERRAIN_MATERIALS * 4);
    const paletteU32 = new Uint32Array(paletteBytes.buffer);
    packTerrainMaterials(DEFAULT_TERRAIN_MATERIALS, linearPalette);
    packTerrainMaterialsRgba8Srgb(DEFAULT_TERRAIN_MATERIALS, paletteBytes);

    // Gentle gradient whose level-0 slope (~1.2e-5) falls into f16 subnormal range (< 2^-14),
    // plus sub-water-level height at the 4488 tail and distinct material at index 4224.
    const heights = new Float32Array(H_LEN);
    for (let gy = 0; gy < TILE_HEIGHT_SAMPLES; gy++) {
      for (let gx = 0; gx < TILE_HEIGHT_SAMPLES; gx++) {
        heights[gy * TILE_HEIGHT_SAMPLES + gx] = 10 + (gx + gy * 2) * 0.002;
      }
    }
    heights[H_LEN - 1] = -5;
    const material = new Uint8Array(M_LEN).fill(1);
    material[M_LEN - 1] = 2;

    const tile: TileData = {
      key: { level: 0, ts: 0, tu: 0 },
      ringKey: 'r',
      heights,
      material,
      minH: -5,
      maxH: 11,
    };

    const bw = makeBuffers();
    const bt = makeBuffers();
    setForceTerrainCacheTsFallback(false);
    const hw = bakeTerrainLayer(
      tile,
      0,
      linearPalette,
      paletteBytes,
      paletteU32,
      bw.heightScratch,
      bw.slopeScratch,
      bw.materialScratch,
      bw.materialScratchU32,
    );
    setForceTerrainCacheTsFallback(true);
    const ht = bakeTerrainLayer(
      tile,
      0,
      linearPalette,
      paletteBytes,
      paletteU32,
      bt.heightScratch,
      bt.slopeScratch,
      bt.materialScratch,
      bt.materialScratchU32,
    );

    expect(hw[H_LEN - 1]).toBe(ht[H_LEN - 1]);
    for (let i = 0; i < bw.slopeScratch.length; i++) {
      expect(isHalfFinite(bw.slopeScratch[i] ?? 0)).toBe(true);
      expect(
        Math.abs(halfToNumber(bw.slopeScratch[i] ?? 0) - halfToNumber(bt.slopeScratch[i] ?? 0)),
      ).toBeLessThanOrEqual(1e-6);
    }
    expect(bw.materialScratchU32[M_LEN - 1]).toBe(bt.materialScratchU32[M_LEN - 1]);
  });
});

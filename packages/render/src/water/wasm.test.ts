import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  type RingSpec,
  TILE_HEIGHT_SAMPLES,
  TILE_MATERIAL_SAMPLES,
  type TileData,
  WATER_KIND_IDS,
} from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { generateSyntheticWaterTile, type SyntheticWaterScenario } from './synthetic.ts';
import { createWaterRippleTexture, packWaterTileData } from './tiles.ts';
import { WATER_TILES_KERNEL_WASM_B64 } from './wasm/bytes.ts';
import {
  getWaterTilesWasmBytes,
  isWaterTilesWasmActive,
  setWaterTilesWasmDisabled,
  WATER_RIPPLE_TEX_MIPS,
  WATER_RIPPLE_TEX_SIZE,
} from './wasm.ts';

const dir = dirname(fileURLToPath(import.meta.url));
const wasmDir = join(dir, 'wasm');

const TEST_RING = {
  radiusM: 1e6,
  widthM: 50_000,
  circumferenceM: 64 * 100_000,
  rimWallHeightM: 1000,
  gravityG: 1,
  star: { colorRGB: [1, 0.96, 0.9], angularRadiusRad: 0.005 },
} as unknown as RingSpec;

function resolveWasmObjdump(): string | null {
  for (const candidate of ['wasm-objdump', '/opt/homebrew/bin/wasm-objdump']) {
    try {
      execFileSync(candidate, ['--version'], { stdio: 'ignore' });
      return candidate;
    } catch {
      // Try next candidate.
    }
  }
  return null;
}

function stripWatComments(src: string): string {
  return src.replace(/;;.*$/gm, '');
}

interface CapturedMip {
  readonly mipLevel: number;
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;
}

function createMockGpuDevice(): { device: GPUDevice; mips: CapturedMip[] } {
  vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 4, COPY_DST: 2 });
  const mips: CapturedMip[] = [];
  const fakeTexture = {
    createView: () => ({}) as GPUTextureView,
    destroy: () => {},
  } as unknown as GPUTexture;
  const device = {
    createTexture: () => fakeTexture,
    createSampler: () => ({}) as GPUSampler,
    queue: {
      writeTexture: (
        dst: { mipLevel?: number },
        data: BufferSource | SharedArrayBuffer,
        _layout: unknown,
        size: { width: number; height: number },
      ) => {
        const view = ArrayBuffer.isView(data)
          ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
          : new Uint8Array(data);
        mips.push({
          mipLevel: dst.mipLevel ?? 0,
          width: size.width,
          height: size.height,
          data: view.slice(),
        });
      },
    },
  } as unknown as GPUDevice;
  return { device, mips };
}

describe('render/water/tiles WAT/WASM accelerator', () => {
  afterEach(() => {
    setWaterTilesWasmDisabled(false);
    vi.unstubAllGlobals();
  });

  it('compiles synchronously <= 4,096 B with zero imports and matches .wasm on disk', () => {
    const bytes = getWaterTilesWasmBytes();
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(4096);
    expect(bytes[0]).toBe(0x00);
    expect(bytes[1]).toBe(0x61);
    expect(bytes[2]).toBe(0x73);
    expect(bytes[3]).toBe(0x6d);
    expect(WebAssembly.validate(bytes as BufferSource)).toBe(true);

    const mod = new WebAssembly.Module(bytes as BufferSource);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);

    const onDisk = readFileSync(join(wasmDir, 'tiles-kernel.wasm'));
    const b64Bytes = Buffer.from(WATER_TILES_KERNEL_WASM_B64, 'base64');
    expect(Buffer.compare(b64Bytes, onDisk)).toBe(0);
    expect(Buffer.compare(Buffer.from(bytes), onDisk)).toBe(0);
    expect(isWaterTilesWasmActive()).toBe(true);

    const hasWat = (() => {
      for (const candidate of ['wat2wasm', '/opt/homebrew/bin/wat2wasm']) {
        try {
          execFileSync(candidate, ['--version'], { stdio: 'ignore' });
          return true;
        } catch {
          // Try next candidate.
        }
      }
      return false;
    })();
    if (hasWat) {
      execFileSync('node', [join(wasmDir, 'build.ts'), '--check'], { stdio: 'pipe' });
    }

    const watSrc = stripWatComments(readFileSync(join(wasmDir, 'tiles-kernel.wat'), 'utf8'));
    const watSimdMatches = watSrc.match(/\b(?:v128|f32x4|f64x2|i32x4|i64x2|i16x8|i8x16)\./g) ?? [];
    expect(watSimdMatches.length).toBeGreaterThan(0);
    expect(watSrc).not.toMatch(/\b(?:relaxed_|laneselect|qfma|qfms|dot_bf16)/);
    expect(watSrc).not.toMatch(/\bmemory\.grow\b/);

    const objdump = resolveWasmObjdump();
    if (objdump) {
      const disasm = execFileSync(objdump, ['-d', join(wasmDir, 'tiles-kernel.wasm')], {
        encoding: 'utf8',
      });
      const binSimdMatches =
        disasm.match(/\b(?:v128|f32x4|f64x2|i32x4|i64x2|i16x8|i8x16)\./g) ?? [];
      expect(binSimdMatches.length).toBeGreaterThan(0);
      expect(disasm).not.toMatch(/\b(?:relaxed|laneselect|qfma|qfms|dot_bf16)/);
      expect(disasm).not.toMatch(/\bmemory\.grow\b/);
    }
  });

  it('matches scalar TS packWaterTileData across synthetic scenarios, levels, seams, and edge guards', () => {
    const scenarios: SyntheticWaterScenario[] = [
      'river-bend',
      'mirror-lake',
      'stormy-sea',
      'glow-marsh',
    ];
    for (const scenario of scenarios) {
      for (const level of [0, 3]) {
        const tile = generateSyntheticWaterTile(
          TEST_RING,
          'wasm-parity',
          { level, ts: 1, tu: 0 },
          scenario,
        );
        const opts =
          scenario === 'river-bend'
            ? { rapidsBoostAt: (s: number) => (s > 96 ? 1.5 : s < 72 ? -0.5 : 0.42) }
            : undefined;

        setWaterTilesWasmDisabled(false);
        const w = packWaterTileData(tile, opts);

        setWaterTilesWasmDisabled(true);
        const t = packWaterTileData(tile, opts);

        expect(w === null).toBe(t === null);
        if (!w || !t) continue;

        expect(w.key).toEqual(t.key);
        expect(w.keyStr).toBe(t.keyStr);
        expect(w.wetCount).toBe(t.wetCount);
        expect(w.dominantKind).toBe(t.dominantKind);
        expect(w.edgeM).toBe(t.edgeM);
        expect(w.flatSurface).toBe(t.flatSurface);
        expect(w.wetS0Frac).toBeCloseTo(t.wetS0Frac, 6);
        expect(w.wetS1Frac).toBeCloseTo(t.wetS1Frac, 6);
        expect(w.wetU0Frac).toBeCloseTo(t.wetU0Frac, 6);
        expect(w.wetU1Frac).toBeCloseTo(t.wetU1Frac, 6);
        expect(Math.abs(w.minSurfaceM - t.minSurfaceM)).toBeLessThan(1e-5);
        expect(Math.abs(w.maxSurfaceM - t.maxSurfaceM)).toBeLessThan(1e-5);

        expect(w.surfaceBed.length).toBe(t.surfaceBed.length);
        for (let i = 0; i < w.surfaceBed.length; i++) {
          expect(Math.abs((w.surfaceBed[i] ?? 0) - (t.surfaceBed[i] ?? 0))).toBeLessThan(1e-5);
        }
        expect(w.meta.length).toBe(t.meta.length);
        for (let i = 0; i < w.meta.length; i++) {
          expect(Math.abs((w.meta[i] ?? 0) - (t.meta[i] ?? 0))).toBeLessThanOrEqual(1);
        }
      }
    }

    // Dry tile returns null cleanly
    const dryTile: TileData = {
      key: { level: 0, ts: 0, tu: 0 },
      ringKey: 'dry',
      heights: new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES).fill(10),
      material: new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES),
      minH: 10,
      maxH: 10,
      waterSurface: new Float32Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES).fill(
        Number.NaN,
      ),
      waterKind: new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES).fill(
        WATER_KIND_IDS.none,
      ),
    };
    setWaterTilesWasmDisabled(false);
    expect(packWaterTileData(dryTile)).toBeNull();

    // Missing flow + NaN height + NaN surface on marked-wet cell + kind >= 8
    const nMat = TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES;
    const heights = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES).fill(5);
    heights[1 * TILE_HEIGHT_SAMPLES + 1] = Number.NaN;
    const wSurf = new Float32Array(nMat).fill(Number.NaN);
    const wKind = new Uint8Array(nMat);
    wKind[10 * TILE_MATERIAL_SAMPLES + 10] = 9; // >= 8 maps to bucket 0, kind retained in meta
    wSurf[10 * TILE_MATERIAL_SAMPLES + 10] = 12.5;
    wKind[20 * TILE_MATERIAL_SAMPLES + 20] = WATER_KIND_IDS.river; // NaN surf -> treated dry
    const edgeTile: TileData = {
      key: { level: 0, ts: 2, tu: -1 },
      ringKey: 'edge',
      heights,
      material: new Uint8Array(nMat),
      minH: 5,
      maxH: 5,
      waterSurface: wSurf,
      waterKind: wKind,
    };
    setWaterTilesWasmDisabled(false);
    const edgeW = packWaterTileData(edgeTile);
    setWaterTilesWasmDisabled(true);
    const edgeT = packWaterTileData(edgeTile);
    expect(edgeW).not.toBeNull();
    expect(edgeT).not.toBeNull();
    if (edgeW && edgeT) {
      expect(edgeW.dominantKind).toBe(edgeT.dominantKind);
      expect(Array.from(edgeW.meta)).toEqual(Array.from(edgeT.meta));
      for (let i = 0; i < edgeW.surfaceBed.length; i++) {
        expect(Math.abs((edgeW.surfaceBed[i] ?? 0) - (edgeT.surfaceBed[i] ?? 0))).toBeLessThan(
          1e-5,
        );
      }
    }
  });

  it('matches scalar TS createWaterRippleTexture across all 9 mip levels within <= 1 LSB', () => {
    const wasmGpu = createMockGpuDevice();
    setWaterTilesWasmDisabled(false);
    createWaterRippleTexture(wasmGpu.device);

    const tsGpu = createMockGpuDevice();
    setWaterTilesWasmDisabled(true);
    createWaterRippleTexture(tsGpu.device);

    expect(wasmGpu.mips.length).toBe(WATER_RIPPLE_TEX_MIPS);
    expect(tsGpu.mips.length).toBe(WATER_RIPPLE_TEX_MIPS);
    expect(wasmGpu.mips[0]?.width).toBe(WATER_RIPPLE_TEX_SIZE);
    expect(wasmGpu.mips[8]?.width).toBe(1);

    for (let mip = 0; mip < WATER_RIPPLE_TEX_MIPS; mip++) {
      const wm = wasmGpu.mips[mip];
      const tm = tsGpu.mips[mip];
      expect(wm).toBeDefined();
      expect(tm).toBeDefined();
      if (!wm || !tm) continue;
      expect(wm.width).toBe(tm.width);
      expect(wm.height).toBe(tm.height);
      expect(wm.data.length).toBe(tm.data.length);
      for (let i = 0; i < wm.data.length; i++) {
        expect(Math.abs((wm.data[i] ?? 0) - (tm.data[i] ?? 0))).toBeLessThanOrEqual(1);
      }
    }
  });

  it('bounds linear memory statically at 8 pages and rejects growth (#5830)', () => {
    const bytes = getWaterTilesWasmBytes();
    expect(bytes).not.toBeNull();
    const mod = new WebAssembly.Module(bytes as BufferSource);
    const inst = new WebAssembly.Instance(mod);
    const mem = inst.exports.mem as WebAssembly.Memory;
    expect(mem.buffer.byteLength).toBe(8 * 65_536);
    expect(() => mem.grow(1)).toThrow(RangeError);
  });

  it('packs tiles and bakes ripple mips well within Rule-9 CI budgets via measureBudget', async () => {
    setWaterTilesWasmDisabled(false);
    const tile = generateSyntheticWaterTile(
      TEST_RING,
      'budget-bench',
      { level: 0, ts: 0, tu: 0 },
      'river-bend',
    );
    const packResult = await measureBudget(
      () => {
        const packed = packWaterTileData(tile);
        return packed?.wetCount ?? 0;
      },
      { rounds: 5, warmups: 1, pauseMs: 5 },
    );
    // Real target <= 0.50 ms; Rule-9 CI ceiling 10x = 5.0 ms.
    expect(packResult.normalisedMs).toBeLessThan(5.0);

    const { device, mips } = createMockGpuDevice();
    const rippleResult = await measureBudget(
      () => {
        mips.length = 0;
        createWaterRippleTexture(device);
      },
      { rounds: 5, warmups: 1, pauseMs: 5 },
    );
    // Real target <= 10.0 ms; Rule-9 CI ceiling 10x = 100.0 ms.
    expect(rippleResult.normalisedMs).toBeLessThan(100.0);

    console.info(
      `[water-tiles-wasm] pack=${packResult.normalisedMs.toFixed(4)} ms, ripple=${rippleResult.normalisedMs.toFixed(4)} ms (factor=${packResult.runnerFactor.toFixed(2)})`,
    );
  });
});

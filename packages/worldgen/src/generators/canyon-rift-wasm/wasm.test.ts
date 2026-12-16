// Differential 0-ULP parity, pure-TS fallback, wat2wasm --check guard,
// and @arcward/perfkit measureBudget tests for `canyon-rift-kernel.wasm`
// (`canyon-rift-v1`, Refs #736, #2219).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TILE_BASE_M, TILE_HEIGHT_SAMPLES, TILE_MATERIAL_SAMPLES } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type RingContext, ringContext } from '../../context/ring-context.ts';
import { canyonRiftV1Generator } from '../canyon-rift-v1.ts';
import { resolveWat2Wasm } from './build.ts';
import { CANYON_RIFT_KERNEL_WASM_B64 } from './bytes.ts';
import {
  CANYON_RIFT_WASM_MAX_BYTES,
  CANYON_RIFT_WASM_MAX_PAGES,
  decodeCanyonRiftWasmBase64,
  disposeCanyonRiftWasmInstance,
  evalCanyonRiftTileWasm,
  getCanyonRiftTileRuntime,
  getCanyonRiftWasmBytes,
  getCanyonRiftWasmModule,
  resetCanyonRiftWasmForTest,
  setCanyonRiftWasmDisabledForTest,
} from './runtime.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));

function stripWatComments(src: string): string {
  return src.replace(/;;.*$/gm, '');
}

function stripTsComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
}

function expectTileParity(
  ctx: RingContext,
  level: number,
  ts: number,
  tu: number,
): {
  minH: number;
  maxH: number;
  hasWater: boolean;
  hasGrass: boolean;
  hasSand: boolean;
  hasRock: boolean;
} {
  setCanyonRiftWasmDisabledForTest(false);
  const wasmTile = canyonRiftV1Generator.generateTile(ctx, { level, ts, tu });
  setCanyonRiftWasmDisabledForTest(true);
  const tsTile = canyonRiftV1Generator.generateTile(ctx, { level, ts, tu });
  setCanyonRiftWasmDisabledForTest(false);

  expect(wasmTile.heights.length).toBe(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
  expect(wasmTile.material.length).toBe(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES);
  expect(Number.isFinite(wasmTile.minH)).toBe(true);
  expect(Number.isFinite(wasmTile.maxH)).toBe(true);
  expect(Math.abs(wasmTile.minH - tsTile.minH)).toBeLessThanOrEqual(1e-12);
  expect(Math.abs(wasmTile.maxH - tsTile.maxH)).toBeLessThanOrEqual(1e-12);

  const wBits = new Uint32Array(
    wasmTile.heights.buffer,
    wasmTile.heights.byteOffset,
    wasmTile.heights.length,
  );
  const tBits = new Uint32Array(
    tsTile.heights.buffer,
    tsTile.heights.byteOffset,
    tsTile.heights.length,
  );
  for (let i = 0; i < wBits.length; i++) {
    expect(wBits[i]).toBe(tBits[i]);
  }

  let hasWater = false;
  let hasGrass = false;
  let hasSand = false;
  let hasRock = false;
  const ids = ctx.materialIds;
  for (let i = 0; i < wasmTile.material.length; i++) {
    const m = wasmTile.material[i];
    expect(m).toBe(tsTile.material[i]);
    if (m === ids.water) hasWater = true;
    if (m === ids.grass) hasGrass = true;
    if (m === ids.sand) hasSand = true;
    if (m === ids.rock) hasRock = true;
  }
  return { minH: wasmTile.minH, maxH: wasmTile.maxH, hasWater, hasGrass, hasSand, hasRock };
}

describe('canyon-rift-kernel WAT/WASM module for canyon-rift-v1 (Refs #736, #2219)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    setCanyonRiftWasmDisabledForTest(false);
    resetCanyonRiftWasmForTest();
  });

  it('is valid fixed-width SIMD, 0 Relaxed SIMD, <= 4,096 B, zero-import, static 2-page bounded, idle-disposable, and passes --check', () => {
    const watSrc = stripWatComments(readFileSync(join(wasmDir, 'canyon-rift-kernel.wat'), 'utf8'));
    expect(watSrc).not.toContain('memory.grow');
    expect(watSrc).toContain('(memory (export "mem") 2 2)');
    expect(watSrc).toMatch(/\b(?:i32x4|f64x2|f32x4)\./);
    expect(watSrc).not.toMatch(/\brelaxed_/);

    const rtSrc = stripTsComments(readFileSync(join(wasmDir, 'runtime.ts'), 'utf8'));
    expect(rtSrc).not.toMatch(/\batob\b|\bBuffer\b|\bDate\.now\b/);
    const genSrc = stripTsComments(readFileSync(join(wasmDir, '../canyon-rift-v1.ts'), 'utf8'));
    expect(genSrc).not.toMatch(/\batob\b|\bBuffer\b/);

    const bytes = getCanyonRiftWasmBytes();
    const diskBytes = new Uint8Array(readFileSync(join(wasmDir, 'canyon-rift-kernel.wasm')));
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(CANYON_RIFT_WASM_MAX_BYTES);
    expect(bytes).toContain(0xfd);
    expect(bytes).toEqual(diskBytes);
    expect(Buffer.from(bytes).toString('base64')).toBe(CANYON_RIFT_KERNEL_WASM_B64);
    expect(WebAssembly.validate(bytes)).toBe(true);

    const mod = getCanyonRiftWasmModule();
    expect(mod).not.toBeNull();
    expect(WebAssembly.Module.imports(mod as WebAssembly.Module)).toEqual([]);

    const { spec } = ringSpecFromName('canyon-wasm-check', presets.small);
    const ctx = ringContext(spec);
    const rt = getCanyonRiftTileRuntime(ctx, 8);
    expect(rt).not.toBeNull();
    expect(rt?.exports.mem.buffer.byteLength).toBe(CANYON_RIFT_WASM_MAX_PAGES * 65_536);
    expect(() => rt?.exports.mem.grow(1)).toThrow(RangeError);

    vi.useFakeTimers();
    try {
      const first = canyonRiftV1Generator.generateTile(ctx, { level: 0, ts: 2, tu: 0 });
      vi.advanceTimersByTime(1100);
      const afterIdle = canyonRiftV1Generator.generateTile(ctx, { level: 0, ts: 2, tu: 0 });
      expect(afterIdle.heights).toEqual(first.heights);
      expect(afterIdle.material).toEqual(first.material);
      disposeCanyonRiftWasmInstance();
      const afterExplicit = canyonRiftV1Generator.generateTile(ctx, { level: 0, ts: 2, tu: 0 });
      expect(afterExplicit.heights).toEqual(first.heights);
    } finally {
      vi.useRealTimers();
    }

    // Invalid base64 returns empty safely without throwing.
    expect(decodeCanyonRiftWasmBase64('!@#').byteLength).toBe(0);
    expect(decodeCanyonRiftWasmBase64('A').byteLength).toBe(0);

    // If wat2wasm is installed, verify committed .wasm and bytes.ts match .wat bit-for-bit.
    if (resolveWat2Wasm() !== null) {
      execFileSync(
        process.execPath,
        ['--experimental-strip-types', join(wasmDir, 'build.ts'), '--check'],
        {
          stdio: 'pipe',
        },
      );
    }
  });

  it('matches pure-TS 0-ULP across open rings (small, bishop, great), s = 0 / C seams, rivers, terraces, and rim walls', () => {
    let sawWater = false;
    let sawGrass = false;
    let sawSand = false;
    let sawRock = false;

    for (const presetName of ['small', 'bishop', 'great'] as const) {
      const override = presets[presetName];
      const { spec } = ringSpecFromName(`canyon-parity-${presetName}`, {
        ...override,
        generator: 'canyon-rift-v1',
      });
      const ctx = ringContext(spec);
      const maxTu = Math.floor(ctx.halfWidthM / TILE_BASE_M);
      const tiles0 = ctx.tilesAround0;

      const probes: readonly [number, number, number][] = [
        [0, 0, 0],
        [0, tiles0 - 1, 0],
        [0, Math.floor(tiles0 * 0.25), Math.floor(maxTu * 0.3)],
        [0, Math.floor(tiles0 * 0.6), -Math.floor(maxTu * 0.94)], // rim escarpment
        [2, 0, 0],
        [4, 1, 0],
        [6, 0, 0],
      ];

      for (const [level, ts, tu] of probes) {
        const res = expectTileParity(ctx, level, ts, tu);
        if (res.hasWater) sawWater = true;
        if (res.hasGrass) sawGrass = true;
        if (res.hasSand) sawSand = true;
        if (res.hasRock) sawRock = true;
      }
    }

    expect(sawWater).toBe(true);
    expect(sawGrass).toBe(true);
    expect(sawSand).toBe(true);
    expect(sawRock).toBe(true);
  });

  it('matches pure-TS across closed cylinders (incl. non-PoT L7 ts=2), guards, multi-ring isolation, and buffer independence', () => {
    const cylPreset = cylinderPresets.islandThree;
    const { spec: cylSpec } = ringSpecFromName('canyon-parity-cyl', {
      ...cylPreset,
      generator: 'canyon-rift-v1',
    });
    expect(cylSpec.ends).toBe('caps');
    const cylCtx = ringContext(cylSpec);
    const maxTu = Math.floor(cylCtx.halfWidthM / TILE_BASE_M);
    expectTileParity(cylCtx, 0, 0, 0);
    expectTileParity(cylCtx, 0, cylCtx.tilesAround0 - 1, Math.floor(maxTu * 0.9)); // end-cap escarpment
    expectTileParity(cylCtx, 7, 2, 0); // non-PoT coarse LOD

    // Multi-ring isolation & buffer independence
    const { spec: specA } = ringSpecFromName('canyon-iso-a', {
      ...presets.small,
      generator: 'canyon-rift-v1',
    });
    const { spec: specB } = ringSpecFromName('canyon-iso-b', {
      ...presets.bishop,
      generator: 'canyon-rift-v1',
    });
    const ctxA = ringContext(specA);
    const ctxB = ringContext(specB);

    const tileA1 = canyonRiftV1Generator.generateTile(ctxA, { level: 0, ts: 3, tu: 1 });
    const snapA1 = tileA1.heights.slice();
    const matA1 = tileA1.material.slice();
    const tileB = canyonRiftV1Generator.generateTile(ctxB, { level: 0, ts: 5, tu: -2 });
    expect(tileB.heights).not.toBe(tileA1.heights);
    expect(tileA1.heights).toEqual(snapA1);
    expect(tileA1.material).toEqual(matA1);

    // Non-finite / out-of-range guards return null safely (falling back cleanly to pure TS)
    expect(evalCanyonRiftTileWasm(ctxA, Number.NaN, 0, 0, 8, 220)).toBeNull();
    expect(evalCanyonRiftTileWasm(ctxA, 0, 0, 0, 8, 220)).toBeNull();
    expect(evalCanyonRiftTileWasm(ctxA, 1, Number.POSITIVE_INFINITY, 0, 8, 220)).toBeNull();
    expect(evalCanyonRiftTileWasm(ctxA, 1, 0, 0, -1, 220)).toBeNull();
    expect(evalCanyonRiftTileWasm(ctxA, 1, 0, 0, 8, Number.NaN)).toBeNull();

    // Missing WebAssembly global falls back cleanly to pure TS
    resetCanyonRiftWasmForTest();
    vi.stubGlobal('WebAssembly', undefined);
    expect(getCanyonRiftWasmModule()).toBeNull();
    const fallbackTile = canyonRiftV1Generator.generateTile(ctxA, { level: 0, ts: 3, tu: 1 });
    expect(fallbackTile.heights).toEqual(snapA1);
    expect(fallbackTile.material).toEqual(matA1);
  });

  it('meets Rule-9 10x normalisedMs L0 tile budget via @arcward/perfkit measureBudget', async () => {
    const { spec } = ringSpecFromName('canyon-perf-small', {
      ...presets.small,
      generator: 'canyon-rift-v1',
    });
    const ctx = ringContext(spec);
    const key = { level: 0, ts: 14, tu: 0 };

    setCanyonRiftWasmDisabledForTest(true);
    const tsM = await measureBudget(() => {
      canyonRiftV1Generator.generateTile(ctx, key);
    });
    setCanyonRiftWasmDisabledForTest(false);
    const wasmM = await measureBudget(() => {
      canyonRiftV1Generator.generateTile(ctx, key);
    });

    console.log(
      `[canyon-rift-wasm] L0 tile: wasm=${wasmM.ms.toFixed(3)} ms (norm=${wasmM.normalisedMs.toFixed(3)} ms, factor=${wasmM.runnerFactor.toFixed(2)}) vs ts=${tsM.ms.toFixed(3)} ms (~${(tsM.ms / Math.max(wasmM.ms, 1e-6)).toFixed(1)}x info; real budget 20 ms, Rule-9 10x cap 200 ms)`,
    );
    expect(wasmM.normalisedMs).toBeLessThan(200);
  });
});

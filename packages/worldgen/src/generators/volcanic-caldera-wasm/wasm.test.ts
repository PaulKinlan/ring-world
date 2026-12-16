// Differential 0-ULP parity, pure-TS fallback, wat2wasm --check guard,
// and @arcward/perfkit measureBudget tests for `volcanic-caldera-kernel.wasm`
// (`volcanic-caldera-v1`, Refs #736, #2219).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TILE_BASE_M, TILE_HEIGHT_SAMPLES, TILE_MATERIAL_SAMPLES } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type RingContext, ringContext } from '../../context/ring-context.ts';
import { volcanicCalderaV1Generator } from '../volcanic-caldera-v1.ts';
import { resolveWat2Wasm } from './build.ts';
import { VOLCANIC_CALDERA_KERNEL_WASM_B64 } from './bytes.ts';
import {
  decodeVolcanicCalderaWasmBase64,
  disposeVolcanicCalderaWasmInstance,
  evalVolcanicCalderaTileWasm,
  getVolcanicCalderaTileRuntime,
  getVolcanicCalderaWasmBytes,
  getVolcanicCalderaWasmModule,
  resetVolcanicCalderaWasmForTest,
  setVolcanicCalderaWasmDisabledForTest,
  VOLCANIC_CALDERA_WASM_MAX_BYTES,
  VOLCANIC_CALDERA_WASM_MAX_PAGES,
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
  hasSnow: boolean;
  hasRock: boolean;
  hasSand: boolean;
  hasGrass: boolean;
} {
  setVolcanicCalderaWasmDisabledForTest(false);
  const wasmTile = volcanicCalderaV1Generator.generateTile(ctx, { level, ts, tu });
  setVolcanicCalderaWasmDisabledForTest(true);
  const tsTile = volcanicCalderaV1Generator.generateTile(ctx, { level, ts, tu });
  setVolcanicCalderaWasmDisabledForTest(false);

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
  let hasSnow = false;
  let hasRock = false;
  let hasSand = false;
  let hasGrass = false;
  const ids = ctx.materialIds;
  for (let i = 0; i < wasmTile.material.length; i++) {
    const m = wasmTile.material[i];
    expect(m).toBe(tsTile.material[i]);
    if (m === ids.water) hasWater = true;
    if (m === ids.snow) hasSnow = true;
    if (m === ids.rock) hasRock = true;
    if (m === ids.sand) hasSand = true;
    if (m === ids.grass) hasGrass = true;
  }
  return {
    minH: wasmTile.minH,
    maxH: wasmTile.maxH,
    hasWater,
    hasSnow,
    hasRock,
    hasSand,
    hasGrass,
  };
}

describe('volcanic-caldera-kernel WAT/WASM module for volcanic-caldera-v1 (Refs #736, #2219)', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    setVolcanicCalderaWasmDisabledForTest(false);
    resetVolcanicCalderaWasmForTest();
  });

  it('is valid, <= 4,096 B, zero-import, static <= 2-page memory (0 memory.grow), fixed-width SIMD, atob/Buffer/Date.now-free, and passes --check', () => {
    const watSrc = readFileSync(join(wasmDir, 'volcanic-caldera-kernel.wat'), 'utf8');
    const strippedWat = stripWatComments(watSrc);
    expect(strippedWat).not.toContain('memory.grow');
    expect(strippedWat).toMatch(/\b(i32x4|f64x2|f32x4)\./);
    expect(strippedWat).not.toMatch(/\brelaxed_/);
    expect(watSrc).toContain('(memory (export "mem") 2 2)');

    const rtSrc = stripTsComments(readFileSync(join(wasmDir, 'runtime.ts'), 'utf8'));
    expect(rtSrc).not.toMatch(/\batob\b|\bBuffer\b|\bDate\.now\b/);
    const genSrc = stripTsComments(
      readFileSync(join(wasmDir, '../volcanic-caldera-v1.ts'), 'utf8'),
    );
    expect(genSrc).not.toMatch(/\batob\b|\bBuffer\b/);

    const bytes = getVolcanicCalderaWasmBytes();
    const diskBytes = new Uint8Array(readFileSync(join(wasmDir, 'volcanic-caldera-kernel.wasm')));
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(VOLCANIC_CALDERA_WASM_MAX_BYTES);
    expect(bytes.includes(0xfd)).toBe(true);
    expect(bytes).toEqual(diskBytes);
    expect(Buffer.from(bytes).toString('base64')).toBe(VOLCANIC_CALDERA_KERNEL_WASM_B64);
    expect(WebAssembly.validate(bytes)).toBe(true);

    const mod = getVolcanicCalderaWasmModule();
    expect(mod).not.toBeNull();
    expect(WebAssembly.Module.imports(mod as WebAssembly.Module)).toEqual([]);

    const { spec } = ringSpecFromName('caldera-wasm-check', presets.small);
    const ctx = ringContext(spec);
    const rt = getVolcanicCalderaTileRuntime(ctx, 8, 8);
    expect(rt).not.toBeNull();
    expect(rt?.exports.mem.buffer.byteLength).toBe(VOLCANIC_CALDERA_WASM_MAX_PAGES * 65_536);
    expect(() => rt?.exports.mem.grow(1)).toThrow(RangeError);

    expect(decodeVolcanicCalderaWasmBase64('!@#').byteLength).toBe(0);
    expect(decodeVolcanicCalderaWasmBase64('A').byteLength).toBe(0);

    if (resolveWat2Wasm() !== null) {
      execFileSync(
        process.execPath,
        ['--experimental-strip-types', join(wasmDir, 'build.ts'), '--check'],
        { stdio: 'pipe' },
      );
    }
  });

  it('matches pure-TS 0-ULP across open rings (small, bishop, great), s = 0 / C seams, caldera rims, crater lakes, shelves, and edges', () => {
    let sawWater = false;
    let sawRock = false;
    let sawGrass = false;

    for (const presetName of ['small', 'bishop', 'great'] as const) {
      const override = presets[presetName];
      const { spec } = ringSpecFromName(`caldera-parity-${presetName}`, {
        ...override,
        generator: 'volcanic-caldera-v1',
      });
      const ctx = ringContext(spec);
      const maxTu = Math.floor(ctx.halfWidthM / TILE_BASE_M);
      const tiles0 = ctx.tilesAround0;

      const probes: readonly [number, number, number][] = [
        [0, 0, 0],
        [0, tiles0 - 1, 0],
        [0, Math.floor(tiles0 * 0.25), Math.floor(maxTu * 0.25)],
        [0, Math.floor(tiles0 * 0.6), -Math.floor(maxTu * 0.92)], // edge lift
        [2, 0, 0],
        [4, 1, 0],
        [6, 0, 0],
      ];

      for (const [level, ts, tu] of probes) {
        const res = expectTileParity(ctx, level, ts, tu);
        if (res.hasWater) sawWater = true;
        if (res.hasRock) sawRock = true;
        if (res.hasGrass) sawGrass = true;
      }
    }

    expect(sawWater).toBe(true);
    expect(sawRock).toBe(true);
    expect(sawGrass).toBe(true);
  });

  it('matches pure-TS across closed cylinders (incl. non-PoT L7 ts=2), guards, multi-ring isolation, and buffer independence', () => {
    const cylPreset = cylinderPresets.islandThree;
    const { spec: cylSpec } = ringSpecFromName('caldera-parity-cyl', {
      ...cylPreset,
      generator: 'volcanic-caldera-v1',
    });
    expect(cylSpec.ends).toBe('caps');
    const cylCtx = ringContext(cylSpec);
    const maxTu = Math.floor(cylCtx.halfWidthM / TILE_BASE_M);
    expectTileParity(cylCtx, 0, 0, 0);
    expectTileParity(cylCtx, 0, cylCtx.tilesAround0 - 1, Math.floor(maxTu * 0.9));
    expectTileParity(cylCtx, 7, 2, 0);

    // Multi-ring isolation (different cellsS & bandPhase -> CELL_TBL re-sync) & buffer independence
    const { spec: specA } = ringSpecFromName('caldera-iso-a', {
      ...presets.small,
      generator: 'volcanic-caldera-v1',
    });
    const { spec: specB } = ringSpecFromName('caldera-iso-b', {
      ...presets.great,
      generator: 'volcanic-caldera-v1',
    });
    const ctxA = ringContext(specA);
    const ctxB = ringContext(specB);

    const tileA1 = volcanicCalderaV1Generator.generateTile(ctxA, { level: 0, ts: 4, tu: 1 });
    const snapA1 = tileA1.heights.slice();
    const matA1 = tileA1.material.slice();
    const tileB = volcanicCalderaV1Generator.generateTile(ctxB, { level: 0, ts: 7, tu: -2 });
    expect(tileB.heights).not.toBe(tileA1.heights);
    expect(tileA1.heights).toEqual(snapA1);
    expect(tileA1.material).toEqual(matA1);

    // Re-evaluate ctxA after ctxB to confirm CELL_TBL cache invalidates cleanly
    const tileA2 = volcanicCalderaV1Generator.generateTile(ctxA, { level: 0, ts: 4, tu: 1 });
    expect(tileA2.heights).toEqual(snapA1);
    expect(tileA2.material).toEqual(matA1);

    // Guards return null safely
    expect(evalVolcanicCalderaTileWasm(ctxA, Number.NaN, 0, 0, 8, 700, 8, 0, 42)).toBeNull();
    expect(evalVolcanicCalderaTileWasm(ctxA, 0, 0, 0, 8, 700, 8, 0, 42)).toBeNull();
    expect(evalVolcanicCalderaTileWasm(ctxA, 1, 0, 0, 8, 700, 21, 0, 42)).toBeNull();
    expect(evalVolcanicCalderaTileWasm(ctxA, 1, 0, 0, -1, 700, 8, 0, 42)).toBeNull();

    // Missing WebAssembly falls back cleanly to pure TS
    resetVolcanicCalderaWasmForTest();
    vi.stubGlobal('WebAssembly', undefined);
    expect(getVolcanicCalderaWasmModule()).toBeNull();
    const fallbackTile = volcanicCalderaV1Generator.generateTile(ctxA, { level: 0, ts: 4, tu: 1 });
    expect(fallbackTile.heights).toEqual(snapA1);
    expect(fallbackTile.material).toEqual(matA1);
  });

  it('meets Rule-9 10x normalisedMs L0 tile budget via @arcward/perfkit measureBudget', async () => {
    const { spec } = ringSpecFromName('caldera-perf-small', {
      ...presets.small,
      generator: 'volcanic-caldera-v1',
    });
    const ctx = ringContext(spec);
    const key = { level: 0, ts: 14, tu: 0 };

    setVolcanicCalderaWasmDisabledForTest(true);
    const tsM = await measureBudget(() => {
      volcanicCalderaV1Generator.generateTile(ctx, key);
    });
    setVolcanicCalderaWasmDisabledForTest(false);
    const wasmM = await measureBudget(() => {
      volcanicCalderaV1Generator.generateTile(ctx, key);
    });

    console.log(
      `[volcanic-caldera-wasm] L0 tile: wasm=${wasmM.ms.toFixed(3)} ms (norm=${wasmM.normalisedMs.toFixed(3)} ms, factor=${wasmM.runnerFactor.toFixed(2)}) vs ts=${tsM.ms.toFixed(3)} ms (~${(tsM.ms / Math.max(wasmM.ms, 1e-6)).toFixed(1)}x info; real budget 20 ms, Rule-9 10x cap 200 ms)`,
    );
    expect(wasmM.normalisedMs).toBeLessThan(200);
  });

  it('disposes cached WASM instance after 1,000 ms idle and re-instantiates with 0-ULP parity', () => {
    vi.useFakeTimers();
    const { spec } = ringSpecFromName('caldera-idle-dispose', {
      ...presets.small,
      generator: 'volcanic-caldera-v1',
    });
    const ctx = ringContext(spec);
    const key = { level: 0, ts: 14, tu: 0 };

    setVolcanicCalderaWasmDisabledForTest(true);
    const tsTile = volcanicCalderaV1Generator.generateTile(ctx, key);
    setVolcanicCalderaWasmDisabledForTest(false);

    const beforeIdle = volcanicCalderaV1Generator.generateTile(ctx, key);
    expect(beforeIdle.heights).toEqual(tsTile.heights);
    expect(beforeIdle.material).toEqual(tsTile.material);

    const rt1 = getVolcanicCalderaTileRuntime(ctx, 8, 8);
    expect(rt1).not.toBeNull();
    vi.advanceTimersByTime(999);
    expect(getVolcanicCalderaTileRuntime(ctx, 8, 8)).toBe(rt1);

    vi.advanceTimersByTime(1);
    const rt2 = getVolcanicCalderaTileRuntime(ctx, 8, 8);
    expect(rt2).not.toBeNull();
    expect(rt2).not.toBe(rt1);

    disposeVolcanicCalderaWasmInstance();
    const rt3 = getVolcanicCalderaTileRuntime(ctx, 8, 8);
    expect(rt3).not.toBeNull();
    expect(rt3).not.toBe(rt2);

    const afterIdle = volcanicCalderaV1Generator.generateTile(ctx, key);
    expect(afterIdle.heights).toEqual(tsTile.heights);
    expect(afterIdle.material).toEqual(tsTile.material);
    expect(afterIdle.minH).toBe(tsTile.minH);
    expect(afterIdle.maxH).toBe(tsTile.maxH);
  });
});

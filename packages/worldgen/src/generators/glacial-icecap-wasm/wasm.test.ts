// Differential bit-exact / <= 1e-12 parity, pure-TS fallback, wat2wasm --check guard,
// and @arcward/perfkit measureBudget tests for `glacial-icecap-kernel.wasm`
// (`glacial-icecap-v1`, Paul Request #13, Refs #736, #2219).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TILE_HEIGHT_SAMPLES, TILE_MATERIAL_SAMPLES } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type RingContext, ringContext } from '../../context/ring-context.ts';
import { glacialIcecapV1Generator } from '../glacial-icecap-v1.ts';
import { resolveWat2Wasm } from './build.ts';
import { GLACIAL_ICECAP_KERNEL_WASM_B64 } from './bytes.ts';
import {
  decodeGlacialIcecapWasmBase64,
  evalGlacialIcecapTileWasm,
  GLACIAL_ICECAP_WASM_MAX_PAGES,
  getGlacialIcecapTileRuntime,
  getGlacialIcecapWasmBytes,
  getGlacialIcecapWasmModule,
  resetGlacialIcecapWasmForTest,
  setGlacialIcecapWasmDisabledForTest,
} from './runtime.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));

function expectTileBitExact(
  ctx: RingContext,
  level: number,
  ts: number,
  tu: number,
): { minH: number; maxH: number; hasWater: boolean; hasRock: boolean; hasSnow: boolean } {
  setGlacialIcecapWasmDisabledForTest(false);
  const wasmTile = glacialIcecapV1Generator.generateTile(ctx, { level, ts, tu });
  setGlacialIcecapWasmDisabledForTest(true);
  const tsTile = glacialIcecapV1Generator.generateTile(ctx, { level, ts, tu });
  setGlacialIcecapWasmDisabledForTest(false);

  expect(wasmTile.heights.length).toBe(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
  expect(wasmTile.material.length).toBe(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES);
  expect(Number.isFinite(wasmTile.minH)).toBe(true);
  expect(Number.isFinite(wasmTile.maxH)).toBe(true);
  expect(Math.abs(wasmTile.minH - tsTile.minH)).toBeLessThanOrEqual(1e-12);
  expect(Math.abs(wasmTile.maxH - tsTile.maxH)).toBeLessThanOrEqual(1e-12);
  expect(Object.is(wasmTile.minH, tsTile.minH)).toBe(true);
  expect(Object.is(wasmTile.maxH, tsTile.maxH)).toBe(true);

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
  let hasRock = false;
  let hasSnow = false;
  const ids = ctx.materialIds;
  for (let i = 0; i < wasmTile.material.length; i++) {
    const m = wasmTile.material[i];
    expect(m).toBe(tsTile.material[i]);
    if (m === ids.water) hasWater = true;
    else if (m === ids.rock) hasRock = true;
    else if (m === ids.snow) hasSnow = true;
  }
  return { minH: wasmTile.minH, maxH: wasmTile.maxH, hasWater, hasRock, hasSnow };
}

describe('glacial-icecap-kernel WAT/WASM module for glacial-icecap-v1 (Refs #736, #2219)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    setGlacialIcecapWasmDisabledForTest(false);
    resetGlacialIcecapWasmForTest();
  });

  it('is valid, <= 4,096 B, zero-import, static <= 2-page memory, atob-free decoded, and passes --check when wat2wasm exists', () => {
    const runtimeBytes = getGlacialIcecapWasmBytes();
    const diskBytes = new Uint8Array(readFileSync(join(wasmDir, 'glacial-icecap-kernel.wasm')));
    expect(runtimeBytes.byteLength).toBeGreaterThan(0);
    expect(runtimeBytes.byteLength).toBeLessThanOrEqual(4096);
    expect(Buffer.compare(runtimeBytes, diskBytes)).toBe(0);

    const decodedLut = decodeGlacialIcecapWasmBase64(GLACIAL_ICECAP_KERNEL_WASM_B64);
    const decodedBuf = Buffer.from(GLACIAL_ICECAP_KERNEL_WASM_B64, 'base64');
    expect(Buffer.compare(decodedLut, decodedBuf)).toBe(0);
    expect(Buffer.compare(runtimeBytes, decodedBuf)).toBe(0);

    expect(WebAssembly.validate(runtimeBytes)).toBe(true);
    const mod = getGlacialIcecapWasmModule();
    expect(mod).not.toBeNull();
    if (mod) {
      expect(WebAssembly.Module.imports(mod)).toEqual([]);
    }

    const ctx = ringContext(
      ringSpecFromName('ice-mem-check', { ...presets.small, generator: 'glacial-icecap-v1' }).spec,
    );
    const rt = getGlacialIcecapTileRuntime(ctx, 12, 100);
    expect(rt).not.toBeNull();
    if (rt) {
      expect(rt.exports.mem.buffer.byteLength).toBeLessThanOrEqual(
        GLACIAL_ICECAP_WASM_MAX_PAGES * 65_536,
      );
    }

    if (resolveWat2Wasm() !== null) {
      execFileSync(process.execPath, [join(wasmDir, 'build.ts'), '--check'], { stdio: 'pipe' });
    }
  });

  it('falls back transparently to pure TS when WebAssembly is undefined', () => {
    const { spec } = ringSpecFromName('ice-no-wasm', {
      ...presets.small,
      generator: 'glacial-icecap-v1',
    });
    const ctx = ringContext(spec);
    const baseline = glacialIcecapV1Generator.generateTile(ctx, { level: 0, ts: 5, tu: 3 });

    resetGlacialIcecapWasmForTest();
    vi.stubGlobal('WebAssembly', undefined);
    expect(getGlacialIcecapWasmModule()).toBeNull();
    expect(getGlacialIcecapTileRuntime(ctx, 12, 100)).toBeNull();

    const fallbackTile = glacialIcecapV1Generator.generateTile(ctx, { level: 0, ts: 5, tu: 3 });
    expect(fallbackTile.heights).toEqual(baseline.heights);
    expect(fallbackTile.material).toEqual(baseline.material);
    expect(Object.is(fallbackTile.minH, baseline.minH)).toBe(true);
    expect(Object.is(fallbackTile.maxH, baseline.maxH)).toBe(true);
  });

  it('matches pure-TS bit-for-bit across open Ringworlds, Great Ringworld seams (s = 0 / C), nunatak peaks, outlet valleys, and bay shelves', () => {
    const specs = [
      ringSpecFromName('ice-small', { ...presets.small, generator: 'glacial-icecap-v1' }).spec,
      ringSpecFromName('velvet-ridge', { ...presets.bishop, generator: 'glacial-icecap-v1' }).spec,
      ringSpecFromName('ice-great-seam', { ...presets.great, generator: 'glacial-icecap-v1' }).spec,
    ];

    let sawWater = false;
    let sawRock = false;
    let sawSnow = false;

    for (const spec of specs) {
      const ctx = ringContext(spec);
      const lastTs0 = ctx.tilesAround0 - 1;
      const coastTu = Math.floor((ctx.halfWidthM * 0.9) / 64);

      for (const [level, ts, tu] of [
        [0, 0, 0],
        [0, lastTs0, 0],
        [0, ctx.tilesAround0, 0],
        [0, -1, 0],
        [0, 5, 3],
        [0, 32, 12],
        [0, 17, coastTu],
        [0, 17, -coastTu],
        [1, 3, -5],
        [3, 2, 4],
        [6, 1, 0],
        [8, 0, 0],
        [10, 0, 0],
        [12, 0, 0],
      ] as const) {
        const res = expectTileBitExact(ctx, level, ts, tu);
        if (res.hasWater) sawWater = true;
        if (res.hasRock) sawRock = true;
        if (res.hasSnow) sawSnow = true;
      }

      // Exact s = 0 / C border parity on WASM output
      const tileLast = glacialIcecapV1Generator.generateTile(ctx, { level: 0, ts: lastTs0, tu: 2 });
      const tileZero = glacialIcecapV1Generator.generateTile(ctx, { level: 0, ts: 0, tu: 2 });
      for (let row = 1; row < TILE_HEIGHT_SAMPLES - 1; row++) {
        expect(tileLast.heights[row * TILE_HEIGHT_SAMPLES + 65]).toBeCloseTo(
          tileZero.heights[row * TILE_HEIGHT_SAMPLES + 1] ?? 0,
          4,
        );
      }
    }

    expect(sawWater).toBe(true);
    expect(sawRock).toBe(true);
    expect(sawSnow).toBe(true);
  });

  it('matches pure-TS bit-for-bit across O’Neill cylinders (islandThree & rama, L0..L7) and NaN / -0 edge cases', () => {
    const islandSpec = ringSpecFromName('ice-island3', {
      ...cylinderPresets.islandThree,
      generator: 'glacial-icecap-v1',
    }).spec;
    const ramaSpec = ringSpecFromName('ice-rama', {
      ...cylinderPresets.rama,
      generator: 'glacial-icecap-v1',
    }).spec;

    const islandCtx = ringContext(islandSpec);
    expect(islandCtx.tilesAround0).toBe(320);

    const capTu = Math.floor((islandCtx.halfWidthM * 0.94) / 64);
    for (const [level, ts, tu] of [
      [0, 0, 0],
      [0, islandCtx.tilesAround0 - 1, 0],
      [0, 12, capTu],
      [0, 12, -capTu],
      [5, 0, 0],
      [5, 1, 1],
      [6, 0, 0],
      [6, 5, 0],
      [7, 0, 0],
      [7, 2, 0],
    ] as const) {
      expectTileBitExact(islandCtx, level, ts, tu);
    }

    const ramaCtx = ringContext(ramaSpec);
    expectTileBitExact(ramaCtx, 0, 0, 0);
    expectTileBitExact(ramaCtx, 0, ramaCtx.tilesAround0 - 1, 0);
    expectTileBitExact(ramaCtx, 2, 4, -3);

    // -0 coordinate parity
    expectTileBitExact(islandCtx, 0, -0, -0);

    // Non-finite tile coordinates throw RangeError identically
    expect(() =>
      glacialIcecapV1Generator.generateTile(islandCtx, { level: 0, ts: Number.NaN, tu: 0 }),
    ).toThrow(RangeError);
    expect(() =>
      glacialIcecapV1Generator.generateTile(islandCtx, {
        level: 0,
        ts: 0,
        tu: Number.POSITIVE_INFINITY,
      }),
    ).toThrow(RangeError);

    // Non-finite ctx.spec.radiusM falls back safely and matches TS bit-for-bit
    const nanRadiusCtx: RingContext = {
      ...islandCtx,
      spec: { ...islandCtx.spec, radiusM: Number.NaN },
    };
    for (const testTu of [0, capTu]) {
      setGlacialIcecapWasmDisabledForTest(false);
      const nanWasm = glacialIcecapV1Generator.generateTile(nanRadiusCtx, {
        level: 0,
        ts: 4,
        tu: testTu,
      });
      setGlacialIcecapWasmDisabledForTest(true);
      const nanTs = glacialIcecapV1Generator.generateTile(nanRadiusCtx, {
        level: 0,
        ts: 4,
        tu: testTu,
      });
      setGlacialIcecapWasmDisabledForTest(false);
      expect(nanWasm.heights).toEqual(nanTs.heights);
      expect(nanWasm.material).toEqual(nanTs.material);
      expect(Object.is(nanWasm.minH, nanTs.minH)).toBe(true);
      expect(Object.is(nanWasm.maxH, nanTs.maxH)).toBe(true);
    }

    // Zero-octave & runtime-guard fallback checks
    const zeroOct = evalGlacialIcecapTileWasm(islandCtx, 1, 0, 0, 0, 120, 6, 17);
    expect(zeroOct).not.toBeNull();
    expect(zeroOct?.heights.length).toBe(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
    expect(evalGlacialIcecapTileWasm(islandCtx, 1, 0, 0, 12, Number.NaN, 6, 17)).toBeNull();

    // Independent buffers across consecutive calls (no WASM linear memory aliasing)
    const first = glacialIcecapV1Generator.generateTile(islandCtx, { level: 0, ts: 0, tu: 0 });
    const snapshotH = new Float32Array(first.heights);
    const snapshotM = new Uint8Array(first.material);
    glacialIcecapV1Generator.generateTile(islandCtx, { level: 0, ts: 40, tu: 10 });
    expect(first.heights).toEqual(snapshotH);
    expect(first.material).toEqual(snapshotM);
  });

  it('meets Rule-9 10x normalisedMs L0 tile budget via @arcward/perfkit measureBudget', async () => {
    const ctx = ringContext(
      ringSpecFromName('ice-perf-wasm', { ...presets.small, generator: 'glacial-icecap-v1' }).spec,
    );

    setGlacialIcecapWasmDisabledForTest(false);
    const wasmBudget = await measureBudget(
      () => glacialIcecapV1Generator.generateTile(ctx, { level: 0, ts: 5, tu: 3 }),
      { rounds: 5, warmups: 2 },
    );

    setGlacialIcecapWasmDisabledForTest(true);
    const tsBudget = await measureBudget(
      () => glacialIcecapV1Generator.generateTile(ctx, { level: 0, ts: 5, tu: 3 }),
      { rounds: 3, warmups: 1 },
    );
    setGlacialIcecapWasmDisabledForTest(false);

    const infoSpeedup = tsBudget.ms / Math.max(1e-6, wasmBudget.ms);
    console.info(
      `[glacial-icecap-wasm] L0 tile: wasm=${wasmBudget.ms.toFixed(3)} ms (norm=${wasmBudget.normalisedMs.toFixed(3)} ms, factor=${wasmBudget.runnerFactor.toFixed(2)}) vs ts=${tsBudget.ms.toFixed(3)} ms (~${infoSpeedup.toFixed(1)}x info; real budget 2 ms, Rule-9 10x cap 20 ms)`,
    );

    // Rule-9 absolute normalisedMs cap only (real budget 2 ms -> 10x CI cap 20 ms; zero wall-clock ratio assertions).
    expect(wasmBudget.normalisedMs).toBeLessThan(20);
  });
});

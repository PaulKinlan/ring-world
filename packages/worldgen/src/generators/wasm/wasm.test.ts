// Differential bit-exact parity, pure-TS fallback, and @arcward/perfkit measureBudget speedup
// tests for `oneill-kernel.wasm` (`oneill-habitat-v1` and `oneill-banded-v1`, issue #2562, Refs #736).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TILE_HEIGHT_SAMPLES, TILE_MATERIAL_SAMPLES } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type RingContext, ringContext } from '../../context/ring-context.ts';
import { resolveWat2Wasm } from '../alpine-fjord-wasm/build.ts';
import { oneillBandedV1Generator } from '../oneill-banded-v1.ts';
import { oneillHabitatV1Generator } from '../oneill-habitat-v1.ts';
import type { WorldGenerator } from '../types.ts';
import { ONEILL_KERNEL_WASM_B64 } from './bytes.ts';
import {
  decodeOneillWasmBase64,
  disposeOneillWasm,
  getOneillTileRuntime,
  getOneillWasmBytes,
  getOneillWasmMemoryBytesForTest,
  getOneillWasmModule,
  ONEILL_WASM_MAX_BYTES,
  ONEILL_WASM_MAX_PAGES,
  resetOneillWasmForTest,
  setOneillWasmDisabledForTest,
} from './runtime.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));

function stripWatComments(src: string): string {
  return src.replace(/;;.*$/gm, '');
}

function stripTsComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
}

function expectTileBitExact(
  gen: WorldGenerator,
  ctx: RingContext,
  level: number,
  ts: number,
  tu: number,
): void {
  setOneillWasmDisabledForTest(false);
  const wasmTile = gen.generateTile(ctx, { level, ts, tu });
  setOneillWasmDisabledForTest(true);
  const tsTile = gen.generateTile(ctx, { level, ts, tu });
  setOneillWasmDisabledForTest(false);

  expect(wasmTile.heights.length).toBe(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
  expect(wasmTile.material.length).toBe(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES);
  expect(Object.is(wasmTile.minH, tsTile.minH)).toBe(true);
  expect(Object.is(wasmTile.maxH, tsTile.maxH)).toBe(true);
  expect(Number.isFinite(wasmTile.minH)).toBe(true);
  expect(Number.isFinite(wasmTile.maxH)).toBe(true);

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
  for (let i = 0; i < wasmTile.material.length; i++) {
    expect(wasmTile.material[i]).toBe(tsTile.material[i]);
  }
}

describe("oneill-kernel WAT/WASM module for O'Neill generators (#2562)", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    setOneillWasmDisabledForTest(false);
    resetOneillWasmForTest();
  });

  it('is valid, <= 4,096 B, fixed-width SIMD only, static <= 3-page memory, zero-import, atob-free, and matches --check', () => {
    const watSrc = readFileSync(join(wasmDir, 'oneill-kernel.wat'), 'utf8');
    const cleanWat = stripWatComments(watSrc);
    expect(cleanWat).not.toContain('memory.grow');
    expect(cleanWat).not.toContain('relaxed');
    expect(cleanWat).toMatch(/\b(v128|i32x4|f64x2)\./);
    expect(watSrc).toContain('(memory (export "mem") 3 3)');

    const rtSrc = stripTsComments(readFileSync(join(wasmDir, 'runtime.ts'), 'utf8'));
    expect(rtSrc).not.toMatch(/\batob\b|\bBuffer\b|\bDate\.now\b/);

    const runtimeBytes = getOneillWasmBytes();
    const diskBytes = new Uint8Array(readFileSync(join(wasmDir, 'oneill-kernel.wasm')));
    expect(runtimeBytes.byteLength).toBeGreaterThan(0);
    expect(runtimeBytes.byteLength).toBeLessThanOrEqual(ONEILL_WASM_MAX_BYTES);
    expect(Buffer.compare(runtimeBytes, diskBytes)).toBe(0);

    const decodedLut = decodeOneillWasmBase64(ONEILL_KERNEL_WASM_B64);
    const decodedBuf = Buffer.from(ONEILL_KERNEL_WASM_B64, 'base64');
    expect(Buffer.compare(decodedLut, decodedBuf)).toBe(0);
    expect(Buffer.compare(runtimeBytes, decodedBuf)).toBe(0);

    expect(WebAssembly.validate(runtimeBytes)).toBe(true);
    const mod = getOneillWasmModule();
    expect(mod).not.toBeNull();
    if (mod) {
      expect(WebAssembly.Module.imports(mod)).toEqual([]);
    }

    const { spec } = ringSpecFromName('hab-mem-check', cylinderPresets.islandThree);
    const ctx = ringContext(spec);
    const rt = getOneillTileRuntime(ctx, 12);
    expect(rt?.exports.mem.buffer.byteLength).toBe(ONEILL_WASM_MAX_PAGES * 65_536);

    if (resolveWat2Wasm() !== null) {
      execFileSync(
        process.execPath,
        ['--experimental-strip-types', join(wasmDir, 'build.ts'), '--check'],
        { stdio: 'pipe' },
      );
    }
  });

  it('falls back transparently to pure TS when WebAssembly is undefined', () => {
    const { spec } = ringSpecFromName('island-three-no-wasm', cylinderPresets.islandThreeBanded);
    const ctx = ringContext(spec);
    const baseline = oneillBandedV1Generator.generateTile(ctx, { level: 0, ts: 20, tu: 0 });

    resetOneillWasmForTest();
    vi.stubGlobal('WebAssembly', undefined);
    expect(getOneillWasmModule()).toBeNull();
    expect(getOneillTileRuntime(ctx, 12)).toBeNull();

    const fallbackTile = oneillBandedV1Generator.generateTile(ctx, { level: 0, ts: 20, tu: 0 });
    expect(fallbackTile.heights).toEqual(baseline.heights);
    expect(fallbackTile.material).toEqual(baseline.material);
    expect(Object.is(fallbackTile.minH, baseline.minH)).toBe(true);
    expect(Object.is(fallbackTile.maxH, baseline.maxH)).toBe(true);
  });

  it('matches pure-TS bit-for-bit across oneill-habitat-v1 presets, seams, caps, and levels 0..12', () => {
    const specs = [
      ringSpecFromName('hab-island3', cylinderPresets.islandThree).spec,
      ringSpecFromName('hab-rama', cylinderPresets.rama).spec,
      ringSpecFromName('hab-dry', { ...cylinderPresets.islandThree, oceanFraction: 0 }).spec,
      ringSpecFromName('hab-wet', { ...cylinderPresets.islandThree, oceanFraction: 0.95 }).spec,
    ];

    for (const spec of specs) {
      const ctx = ringContext(spec);
      const lastTs0 = ctx.tilesAround0 - 1;
      const capTu = Math.floor((ctx.halfWidthM * 0.95) / 64);
      for (const [level, ts, tu] of [
        [0, 0, 0],
        [0, lastTs0, 0],
        [0, -1, -capTu],
        [0, 17, capTu],
        [1, 3, -5],
        [2, 2, 4],
        [4, 1, 0],
        [8, 0, 0],
        [12, 0, 0],
      ] as const) {
        expectTileBitExact(oneillHabitatV1Generator, ctx, level, ts, tu);
      }
    }
  });

  it('matches pure-TS bit-for-bit across oneill-banded-v1 land, window, shoulder, seam, and levels 0..12', () => {
    const specs = [
      ringSpecFromName('ban-island3', cylinderPresets.islandThreeBanded).spec,
      ringSpecFromName('ban-4strips', { ...cylinderPresets.islandThreeBanded, bands: 4 }).spec,
      ringSpecFromName('ban-3pairs', { ...cylinderPresets.islandThreeBanded, bands: 3 }).spec,
      ringSpecFromName('ban-dry', { ...cylinderPresets.islandThreeBanded, oceanFraction: 0 }).spec,
    ];

    for (const spec of specs) {
      const ctx = ringContext(spec);
      const landMidTs = Math.floor(ctx.spec.circumferenceM / 12 / 64);
      const shoulderTs = Math.floor(ctx.spec.circumferenceM / 6 / 64);
      const winMidTs = Math.floor((ctx.spec.circumferenceM * 0.22) / 64);
      const capTu = Math.floor((ctx.halfWidthM * 0.95) / 64);
      for (const [level, ts, tu] of [
        [0, 0, 0],
        [0, ctx.tilesAround0 - 1, 0],
        [0, landMidTs, -3],
        [0, shoulderTs, 2],
        [0, winMidTs, 0],
        [0, winMidTs, capTu],
        [0, landMidTs, -capTu],
        [1, Math.floor(shoulderTs / 2), -2],
        [2, Math.floor(landMidTs / 4), 1],
        [4, 0, 0],
        [8, 0, 0],
        [12, 0, 0],
      ] as const) {
        expectTileBitExact(oneillBandedV1Generator, ctx, level, ts, tu);
      }
    }
  });

  it('returns independent height and material buffers across consecutive generateTile calls', () => {
    const { spec } = ringSpecFromName('hab-indep', cylinderPresets.islandThree);
    const ctx = ringContext(spec);
    const first = oneillHabitatV1Generator.generateTile(ctx, { level: 0, ts: 0, tu: 0 });
    const snapshot = new Float32Array(first.heights);
    const snapshotMat = new Uint8Array(first.material);

    oneillHabitatV1Generator.generateTile(ctx, { level: 0, ts: 25, tu: 8 });
    expect(first.heights).toEqual(snapshot);
    expect(first.material).toEqual(snapshotMat);
  });

  it('passes Rule-9 10x tileGenMs budget (40 ms) and logs L0 speedup over pure TS', async () => {
    const habCtx = ringContext(ringSpecFromName('perf-hab', cylinderPresets.islandThree).spec);
    const banCtx = ringContext(
      ringSpecFromName('perf-ban', cylinderPresets.islandThreeBanded).spec,
    );
    const banLandTs = Math.floor(banCtx.spec.circumferenceM / 12 / 64);

    setOneillWasmDisabledForTest(false);
    const habWasm = await measureBudget(
      () => oneillHabitatV1Generator.generateTile(habCtx, { level: 0, ts: 12, tu: 0 }),
      { rounds: 5, warmups: 2 },
    );
    const banWasm = await measureBudget(
      () => oneillBandedV1Generator.generateTile(banCtx, { level: 0, ts: banLandTs, tu: 0 }),
      { rounds: 5, warmups: 2 },
    );

    setOneillWasmDisabledForTest(true);
    const habTs = await measureBudget(
      () => oneillHabitatV1Generator.generateTile(habCtx, { level: 0, ts: 12, tu: 0 }),
      { rounds: 3, warmups: 1 },
    );
    const banTs = await measureBudget(
      () => oneillBandedV1Generator.generateTile(banCtx, { level: 0, ts: banLandTs, tu: 0 }),
      { rounds: 3, warmups: 1 },
    );
    setOneillWasmDisabledForTest(false);

    const habSpeedup = habTs.ms / Math.max(1e-6, habWasm.ms);
    const banSpeedup = banTs.ms / Math.max(1e-6, banWasm.ms);
    console.log(
      `[oneill-wasm] habitat L0: wasm=${habWasm.ms.toFixed(3)} ms (norm=${habWasm.normalisedMs.toFixed(3)} ms) vs ts=${habTs.ms.toFixed(3)} ms (${habSpeedup.toFixed(1)}x); banded L0: wasm=${banWasm.ms.toFixed(3)} ms (norm=${banWasm.normalisedMs.toFixed(3)} ms) vs ts=${banTs.ms.toFixed(3)} ms (${banSpeedup.toFixed(1)}x)`,
    );

    // Real budget: BUDGETS.tileGenMs (4 ms) -> Rule-9 10x CI cap = 40 ms (speedup logged above).
    expect(habWasm.normalisedMs).toBeLessThan(40);
    expect(banWasm.normalisedMs).toBeLessThan(40);
  });

  it('releases linear memory to 0 B after idle timeout and preserves 0-ULP parity on re-instantiation', () => {
    resetOneillWasmForTest();
    expect(getOneillWasmMemoryBytesForTest()).toBe(0);

    vi.useFakeTimers();
    const ctx = ringContext(ringSpecFromName('hab-idle', cylinderPresets.islandThree).spec);
    const first = oneillHabitatV1Generator.generateTile(ctx, { level: 0, ts: 4, tu: 0 });
    expect(getOneillWasmMemoryBytesForTest()).toBe(ONEILL_WASM_MAX_PAGES * 65_536);

    vi.advanceTimersByTime(999);
    expect(getOneillWasmMemoryBytesForTest()).toBe(ONEILL_WASM_MAX_PAGES * 65_536);
    vi.advanceTimersByTime(1);
    expect(getOneillWasmMemoryBytesForTest()).toBe(0);

    const second = oneillHabitatV1Generator.generateTile(ctx, { level: 0, ts: 4, tu: 0 });
    expect(getOneillWasmMemoryBytesForTest()).toBe(ONEILL_WASM_MAX_PAGES * 65_536);
    expect(second.heights).toEqual(first.heights);
    expect(second.material).toEqual(first.material);

    disposeOneillWasm();
    expect(getOneillWasmMemoryBytesForTest()).toBe(0);
  });
});

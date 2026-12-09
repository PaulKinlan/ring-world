// Parity, fallback, size-budget, and @arcward/perfkit benchmark tests for coral-atoll-wasm (Refs #736, #2219).
import {
  TILE_HEIGHT_SAMPLES,
  TILE_MATERIAL_SAMPLES,
  type TileData,
  type TileKey,
} from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it } from 'vitest';
import { ringContext } from '../../context/ring-context.ts';
import { coralAtollV1Generator } from '../coral-atoll-v1.ts';
import { resolveWat2Wasm } from './build.ts';
import { CORAL_ATOLL_KERNEL_WASM_B64 } from './bytes.ts';
import {
  CORAL_ATOLL_WASM_MAX_PAGES,
  decodeCoralAtollWasmBase64,
  getCoralAtollTileRuntime,
  getCoralAtollWasmBytes,
  getCoralAtollWasmModule,
  resetCoralAtollWasmForTest,
  setCoralAtollWasmDisabledForTest,
} from './runtime.ts';

function assertBitExactTile(wasmTile: TileData, tsTile: TileData, label: string): void {
  expect(wasmTile.heights.length, `${label} heights.length`).toBe(
    TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES,
  );
  expect(wasmTile.material.length, `${label} material.length`).toBe(
    TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES,
  );
  expect(
    Object.is(wasmTile.minH, tsTile.minH),
    `${label} minH=${wasmTile.minH} vs ${tsTile.minH}`,
  ).toBe(true);
  expect(
    Object.is(wasmTile.maxH, tsTile.maxH),
    `${label} maxH=${wasmTile.maxH} vs ${tsTile.maxH}`,
  ).toBe(true);
  for (let i = 0; i < tsTile.heights.length; i++) {
    expect(
      Object.is(wasmTile.heights[i], tsTile.heights[i]),
      `${label} height[${i}] wasm=${wasmTile.heights[i]} vs ts=${tsTile.heights[i]}`,
    ).toBe(true);
  }
  for (let i = 0; i < tsTile.material.length; i++) {
    expect(wasmTile.material[i], `${label} material[${i}]`).toBe(tsTile.material[i]);
  }
}

describe('coral-atoll-kernel WAT/WASM module for coral-atoll-v1 (Refs #736, #2219)', () => {
  afterEach(() => {
    setCoralAtollWasmDisabledForTest(false);
    resetCoralAtollWasmForTest();
  });

  it('is valid, <= 4,096 B, zero-import, static <= 2-page memory, atob-free decoded, and passes --check when wat2wasm exists', async () => {
    const bytes = getCoralAtollWasmBytes();
    const decoded = decodeCoralAtollWasmBase64(CORAL_ATOLL_KERNEL_WASM_B64);
    expect(bytes).toEqual(decoded);
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.validate(bytes)).toBe(true);

    const mod = getCoralAtollWasmModule();
    expect(mod).not.toBeNull();
    expect(WebAssembly.Module.imports(mod as WebAssembly.Module).length).toBe(0);

    const ctx = ringContext({
      ...ringSpecFromName('velvet-ridge', { ringClass: 'great' }).spec,
      generator: 'coral-atoll-v1',
    });
    const rt = getCoralAtollTileRuntime(ctx, 12);
    expect(rt).not.toBeNull();
    expect(rt?.exports.mem.buffer.byteLength).toBe(CORAL_ATOLL_WASM_MAX_PAGES * 65_536);

    const wat2wasm = resolveWat2Wasm();
    if (wat2wasm !== null) {
      const { execFileSync } = await import('node:child_process');
      const { fileURLToPath } = await import('node:url');
      const { dirname, join } = await import('node:path');
      const buildPath = join(dirname(fileURLToPath(import.meta.url)), 'build.ts');
      expect(() =>
        execFileSync(process.execPath, [buildPath, '--check'], { stdio: 'pipe' }),
      ).not.toThrow();
    }
  });

  it('falls back seamlessly to pure TypeScript when WebAssembly is undefined', () => {
    const ctx = ringContext({
      ...ringSpecFromName('velvet-ridge', { ringClass: 'bishop' }).spec,
      generator: 'coral-atoll-v1',
    });
    const key: TileKey = { level: 0, ts: 4, tu: 1 };
    const wasmTile = coralAtollV1Generator.generateTile(ctx, key);

    const origWebAssembly = globalThis.WebAssembly;
    resetCoralAtollWasmForTest();
    Object.defineProperty(globalThis, 'WebAssembly', {
      value: undefined,
      configurable: true,
      writable: true,
    });
    try {
      expect(getCoralAtollWasmModule()).toBeNull();
      const tsTile = coralAtollV1Generator.generateTile(ctx, key);
      assertBitExactTile(wasmTile, tsTile, 'WebAssembly-undefined fallback');
    } finally {
      Object.defineProperty(globalThis, 'WebAssembly', {
        value: origWebAssembly,
        configurable: true,
        writable: true,
      });
    }
  });

  it('matches pure-TS bit-for-bit across open Ringworlds (small/bishop/great), s = 0 / C seams, and levels 0..12', () => {
    const ringClasses = ['small', 'bishop', 'great'] as const;
    for (const ringClass of ringClasses) {
      const ctx = ringContext({
        ...ringSpecFromName(`atoll-${ringClass}`, { ringClass }).spec,
        seed: 441209n,
        generator: 'coral-atoll-v1',
      });
      const keys: TileKey[] = [
        { level: 0, ts: 0, tu: 0 },
        { level: 0, ts: ctx.tilesAround0 - 1, tu: 2 },
        { level: 0, ts: Math.floor(ctx.tilesAround0 * 0.41), tu: -9 },
        { level: 3, ts: 2, tu: -1 },
        { level: 7, ts: 3, tu: 1 },
        { level: 12, ts: 0, tu: 0 },
      ];
      for (const key of keys) {
        setCoralAtollWasmDisabledForTest(false);
        const wasmTile = coralAtollV1Generator.generateTile(ctx, key);
        setCoralAtollWasmDisabledForTest(true);
        const tsTile = coralAtollV1Generator.generateTile(ctx, key);
        assertBitExactTile(wasmTile, tsTile, `${ringClass} L${key.level} (${key.ts},${key.tu})`);
      }
    }
  });

  it('matches pure-TS bit-for-bit across O’Neill cylinders (islandThree, L7 ts=2, rama) and NaN / -0 edge cases', () => {
    const cylSpecs = [
      ringSpecFromName('atoll-island', cylinderPresets.islandThree).spec,
      ringSpecFromName('atoll-rama', cylinderPresets.rama).spec,
    ];
    for (const base of cylSpecs) {
      const ctx = ringContext({ ...base, generator: 'coral-atoll-v1' });
      const keys: TileKey[] = [
        { level: 0, ts: 0, tu: 0 },
        { level: 0, ts: ctx.tilesAround0 - 1, tu: 12 },
        { level: 0, ts: 6, tu: -16 },
        { level: 4, ts: 1, tu: -1 },
        { level: 7, ts: 2, tu: 0 },
        { level: 7, ts: 0, tu: -0 },
      ];
      for (const key of keys) {
        setCoralAtollWasmDisabledForTest(false);
        const wasmTile = coralAtollV1Generator.generateTile(ctx, key);
        setCoralAtollWasmDisabledForTest(true);
        const tsTile = coralAtollV1Generator.generateTile(ctx, key);
        assertBitExactTile(wasmTile, tsTile, `${base.name} L${key.level} (${key.ts},${key.tu})`);
      }
    }

    const baseCtx = ringContext({
      ...ringSpecFromName('edge', { ringClass: 'small' }).spec,
      generator: 'coral-atoll-v1',
    });
    const nanCtx = { ...baseCtx, builderBandPhase: Number.NaN };
    setCoralAtollWasmDisabledForTest(false);
    const nanWasm = coralAtollV1Generator.generateTile(nanCtx, { level: 0, ts: 0, tu: 0 });
    setCoralAtollWasmDisabledForTest(true);
    const nanTs = coralAtollV1Generator.generateTile(nanCtx, { level: 0, ts: 0, tu: 0 });
    assertBitExactTile(nanWasm, nanTs, 'NaN builderBandPhase');
  });

  it('meets Rule-9 10x normalisedMs L0 tile budget via @arcward/perfkit measureBudget', async () => {
    const ctx = ringContext({
      ...ringSpecFromName('velvet-ridge', { ringClass: 'bishop' }).spec,
      generator: 'coral-atoll-v1',
    });
    const key: TileKey = { level: 0, ts: 4, tu: 1 };

    setCoralAtollWasmDisabledForTest(false);
    const wasmM = await measureBudget(() => coralAtollV1Generator.generateTile(ctx, key), {
      rounds: 8,
      warmups: 2,
      pauseMs: 2,
    });
    setCoralAtollWasmDisabledForTest(true);
    const tsM = await measureBudget(() => coralAtollV1Generator.generateTile(ctx, key), {
      rounds: 3,
      warmups: 1,
      pauseMs: 2,
    });

    const speedupInfo = tsM.normalisedMs / Math.max(wasmM.normalisedMs, 1e-6);
    console.info(
      `[coral-atoll-wasm] L0 tile: wasm=${wasmM.ms.toFixed(3)} ms (norm=${wasmM.normalisedMs.toFixed(3)} ms, factor=${wasmM.runnerFactor.toFixed(2)}) vs ts=${tsM.ms.toFixed(3)} ms (~${speedupInfo.toFixed(1)}x info; real budget 2 ms, Rule-9 10x cap 20 ms)`,
    );
    // Rule-9: assert normalized runtime only at 10x real budget (never assert wall-clock ratio).
    expect(wasmM.normalisedMs).toBeLessThan(20);
  });
});

// Parity, fallback, size-budget, and @arcward/perfkit benchmark tests for volcanic-caldera-wasm (Refs #736, #2219).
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
import { volcanicCalderaV1Generator } from '../volcanic-caldera-v1.ts';
import { resolveWat2Wasm } from './build.ts';
import { VOLCANIC_CALDERA_KERNEL_WASM_B64 } from './bytes.ts';
import {
  decodeVolcanicCalderaWasmBase64,
  getVolcanicCalderaTileRuntime,
  getVolcanicCalderaWasmBytes,
  getVolcanicCalderaWasmModule,
  resetVolcanicCalderaWasmForTest,
  setVolcanicCalderaWasmDisabledForTest,
  VOLCANIC_CALDERA_WASM_MAX_PAGES,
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

describe('volcanic-caldera-kernel WAT/WASM module for volcanic-caldera-v1 (Refs #736, #2219)', () => {
  afterEach(() => {
    setVolcanicCalderaWasmDisabledForTest(false);
    resetVolcanicCalderaWasmForTest();
  });

  it('is valid, <= 4,096 B, zero-import, static <= 2-page memory, atob-free decoded, and passes --check when wat2wasm exists', async () => {
    const bytes = getVolcanicCalderaWasmBytes();
    const decoded = decodeVolcanicCalderaWasmBase64(VOLCANIC_CALDERA_KERNEL_WASM_B64);
    expect(bytes).toEqual(decoded);
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.validate(bytes)).toBe(true);

    const mod = getVolcanicCalderaWasmModule();
    expect(mod).not.toBeNull();
    expect(WebAssembly.Module.imports(mod as WebAssembly.Module).length).toBe(0);

    const ctx = ringContext({
      ...ringSpecFromName('velvet-ridge', { ringClass: 'great' }).spec,
      generator: 'volcanic-caldera-v1',
    });
    const rt = getVolcanicCalderaTileRuntime(ctx, 12);
    expect(rt).not.toBeNull();
    expect(rt?.exports.mem.buffer.byteLength).toBe(VOLCANIC_CALDERA_WASM_MAX_PAGES * 65_536);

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
      generator: 'volcanic-caldera-v1',
    });
    const key: TileKey = { level: 0, ts: 5, tu: -3 };
    const wasmTile = volcanicCalderaV1Generator.generateTile(ctx, key);

    const origWebAssembly = globalThis.WebAssembly;
    resetVolcanicCalderaWasmForTest();
    Object.defineProperty(globalThis, 'WebAssembly', {
      value: undefined,
      configurable: true,
      writable: true,
    });
    try {
      expect(getVolcanicCalderaWasmModule()).toBeNull();
      const tsTile = volcanicCalderaV1Generator.generateTile(ctx, key);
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
        ...ringSpecFromName(`caldera-${ringClass}`, { ringClass }).spec,
        seed: 912345n,
        generator: 'volcanic-caldera-v1',
      });
      const keys: TileKey[] = [
        { level: 0, ts: 0, tu: 0 },
        { level: 0, ts: ctx.tilesAround0 - 1, tu: -2 },
        { level: 0, ts: Math.floor(ctx.tilesAround0 * 0.37), tu: 14 },
        { level: 3, ts: 1, tu: -1 },
        { level: 7, ts: 3, tu: 2 },
        { level: 12, ts: 0, tu: 0 },
      ];
      for (const key of keys) {
        setVolcanicCalderaWasmDisabledForTest(false);
        const wasmTile = volcanicCalderaV1Generator.generateTile(ctx, key);
        setVolcanicCalderaWasmDisabledForTest(true);
        const tsTile = volcanicCalderaV1Generator.generateTile(ctx, key);
        assertBitExactTile(wasmTile, tsTile, `${ringClass} L${key.level} (${key.ts},${key.tu})`);
      }
    }
  });

  it('matches pure-TS bit-for-bit across O’Neill cylinders (islandThree, L7 ts=2, rama) and NaN / -0 edge cases', () => {
    const cylSpecs = [
      ringSpecFromName('caldera-island', cylinderPresets.islandThree).spec,
      ringSpecFromName('caldera-rama', cylinderPresets.rama).spec,
    ];
    for (const base of cylSpecs) {
      const ctx = ringContext({ ...base, generator: 'volcanic-caldera-v1' });
      const keys: TileKey[] = [
        { level: 0, ts: 0, tu: 0 },
        { level: 0, ts: ctx.tilesAround0 - 1, tu: 10 },
        { level: 0, ts: 7, tu: -18 },
        { level: 4, ts: 1, tu: -1 },
        { level: 7, ts: 2, tu: 0 },
        { level: 7, ts: 0, tu: -0 },
      ];
      for (const key of keys) {
        setVolcanicCalderaWasmDisabledForTest(false);
        const wasmTile = volcanicCalderaV1Generator.generateTile(ctx, key);
        setVolcanicCalderaWasmDisabledForTest(true);
        const tsTile = volcanicCalderaV1Generator.generateTile(ctx, key);
        assertBitExactTile(wasmTile, tsTile, `${base.name} L${key.level} (${key.ts},${key.tu})`);
      }
    }

    // NaN builderBandPhase & out-of-range coordinate fallback remain identical to TS.
    const baseCtx = ringContext({
      ...ringSpecFromName('edge', { ringClass: 'small' }).spec,
      generator: 'volcanic-caldera-v1',
    });
    const nanCtx = { ...baseCtx, builderBandPhase: Number.NaN };
    setVolcanicCalderaWasmDisabledForTest(false);
    const nanWasm = volcanicCalderaV1Generator.generateTile(nanCtx, { level: 0, ts: 0, tu: 0 });
    setVolcanicCalderaWasmDisabledForTest(true);
    const nanTs = volcanicCalderaV1Generator.generateTile(nanCtx, { level: 0, ts: 0, tu: 0 });
    assertBitExactTile(nanWasm, nanTs, 'NaN builderBandPhase');
  });

  it('meets Rule-9 10x normalisedMs L0 tile budget via @arcward/perfkit measureBudget', async () => {
    const ctx = ringContext({
      ...ringSpecFromName('velvet-ridge', { ringClass: 'bishop' }).spec,
      generator: 'volcanic-caldera-v1',
    });
    const key: TileKey = { level: 0, ts: 7, tu: 2 };

    setVolcanicCalderaWasmDisabledForTest(false);
    const wasmM = await measureBudget(() => volcanicCalderaV1Generator.generateTile(ctx, key), {
      rounds: 8,
      warmups: 2,
      pauseMs: 2,
    });
    setVolcanicCalderaWasmDisabledForTest(true);
    const tsM = await measureBudget(() => volcanicCalderaV1Generator.generateTile(ctx, key), {
      rounds: 3,
      warmups: 1,
      pauseMs: 2,
    });

    const speedupInfo = tsM.normalisedMs / Math.max(wasmM.normalisedMs, 1e-6);
    console.info(
      `[volcanic-caldera-wasm] L0 tile: wasm=${wasmM.ms.toFixed(3)} ms (norm=${wasmM.normalisedMs.toFixed(3)} ms, factor=${wasmM.runnerFactor.toFixed(2)}) vs ts=${tsM.ms.toFixed(3)} ms (~${speedupInfo.toFixed(1)}x info; real budget 2 ms, Rule-9 10x cap 20 ms)`,
    );
    // Rule-9: assert normalized runtime only at 10x real budget (never assert wall-clock ratio).
    expect(wasmM.normalisedMs).toBeLessThan(20);
  });
});

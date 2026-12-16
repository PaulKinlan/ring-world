// Differential bit-exact / <= 1e-12 parity, pure-TS fallback, wat2wasm --check guard,
// and @arcward/perfkit measureBudget tests for `archipelago-kernel.wasm`
// (`archipelago-v1`, Paul Request #13, Refs #736, #2219).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TILE_HEIGHT_SAMPLES, TILE_MATERIAL_SAMPLES } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type RingContext, ringContext } from '../../context/ring-context.ts';
import { archipelagoV1Generator } from '../archipelago-v1.ts';
import { resolveWat2Wasm } from './build.ts';
import { ARCHIPELAGO_KERNEL_WASM_B64 } from './bytes.ts';
import {
  ARCHIPELAGO_WASM_MAX_PAGES,
  decodeArchipelagoWasmBase64,
  disposeArchipelagoWasmInstance,
  evalArchipelagoTileWasm,
  getArchipelagoTileRuntime,
  getArchipelagoWasmBytes,
  getArchipelagoWasmModule,
  resetArchipelagoWasmForTest,
  setArchipelagoWasmDisabledForTest,
} from './runtime.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));

function stripWatComments(src: string): string {
  return src.replace(/;;.*$/gm, '');
}

function stripTsComments(src: string): string {
  return src.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
}

function expectTileParity(
  ctx: RingContext,
  level: number,
  ts: number,
  tu: number,
): { minH: number; maxH: number } {
  setArchipelagoWasmDisabledForTest(false);
  const wasmTile = archipelagoV1Generator.generateTile(ctx, { level, ts, tu });
  setArchipelagoWasmDisabledForTest(true);
  const tsTile = archipelagoV1Generator.generateTile(ctx, { level, ts, tu });
  setArchipelagoWasmDisabledForTest(false);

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
  for (let i = 0; i < wasmTile.material.length; i++) {
    expect(wasmTile.material[i]).toBe(tsTile.material[i]);
  }
  return { minH: wasmTile.minH, maxH: wasmTile.maxH };
}

describe('archipelago-kernel WAT/WASM module for archipelago-v1 (Refs #736, #2219)', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    setArchipelagoWasmDisabledForTest(false);
    resetArchipelagoWasmForTest();
  });

  it('is valid, <= 4,096 B, zero-import, static <= 2-page memory (0 memory.grow), fixed-width SIMD, atob-free/Date.now-free decoded, and passes --check when wat2wasm exists', () => {
    const watSrc = readFileSync(join(wasmDir, 'archipelago-kernel.wat'), 'utf8');
    const strippedWat = stripWatComments(watSrc);
    expect(strippedWat).not.toContain('memory.grow');
    expect(strippedWat).toMatch(/\b(i32x4|f64x2|f32x4)\./);
    expect(strippedWat).not.toMatch(/\brelaxed_/);
    expect(watSrc).toContain('(memory (export "mem") 2 2)');

    const rtSrc = stripTsComments(readFileSync(join(wasmDir, 'runtime.ts'), 'utf8'));
    expect(rtSrc).not.toMatch(/\batob\b|\bBuffer\b|\bDate\.now\b/);

    const runtimeBytes = getArchipelagoWasmBytes();
    const diskBytes = new Uint8Array(readFileSync(join(wasmDir, 'archipelago-kernel.wasm')));
    expect(runtimeBytes.byteLength).toBeGreaterThan(0);
    expect(runtimeBytes.byteLength).toBeLessThanOrEqual(4096);
    expect(runtimeBytes.includes(0xfd)).toBe(true);
    expect(Buffer.compare(runtimeBytes, diskBytes)).toBe(0);

    const decodedLut = decodeArchipelagoWasmBase64(ARCHIPELAGO_KERNEL_WASM_B64);
    const decodedBuf = Buffer.from(ARCHIPELAGO_KERNEL_WASM_B64, 'base64');
    expect(Buffer.compare(decodedLut, decodedBuf)).toBe(0);
    expect(Buffer.compare(runtimeBytes, decodedBuf)).toBe(0);

    expect(WebAssembly.validate(runtimeBytes)).toBe(true);
    const mod = getArchipelagoWasmModule();
    expect(mod).not.toBeNull();
    if (mod) {
      expect(WebAssembly.Module.imports(mod)).toEqual([]);
    }

    const ctx = ringContext(
      ringSpecFromName('arch-mem-check', { ...presets.small, generator: 'archipelago-v1' }).spec,
    );
    const rt = getArchipelagoTileRuntime(ctx, 12);
    expect(rt).not.toBeNull();
    if (rt) {
      expect(rt.exports.mem.buffer.byteLength).toBe(ARCHIPELAGO_WASM_MAX_PAGES * 65_536);
      expect(() => rt.exports.mem.grow(1)).toThrow(RangeError);
    }

    if (resolveWat2Wasm() !== null) {
      execFileSync(process.execPath, [join(wasmDir, 'build.ts'), '--check'], { stdio: 'pipe' });
    }
  });

  it('falls back transparently to pure TS when WebAssembly is undefined', () => {
    const { spec } = ringSpecFromName('arch-no-wasm', {
      ...presets.small,
      generator: 'archipelago-v1',
    });
    const ctx = ringContext(spec);
    const baseline = archipelagoV1Generator.generateTile(ctx, { level: 0, ts: 14, tu: 0 });

    resetArchipelagoWasmForTest();
    vi.stubGlobal('WebAssembly', undefined);
    expect(getArchipelagoWasmModule()).toBeNull();
    expect(getArchipelagoTileRuntime(ctx, 12)).toBeNull();

    const fallbackTile = archipelagoV1Generator.generateTile(ctx, { level: 0, ts: 14, tu: 0 });
    expect(fallbackTile.heights).toEqual(baseline.heights);
    expect(fallbackTile.material).toEqual(baseline.material);
    expect(Math.abs(fallbackTile.minH - baseline.minH)).toBeLessThanOrEqual(1e-12);
    expect(Math.abs(fallbackTile.maxH - baseline.maxH)).toBeLessThanOrEqual(1e-12);
  });

  it('matches pure-TS across open Ringworlds, Great Ringworld seams (s = 0 / C), negative bathymetry, volcanic peaks, and rim walls', () => {
    const specs = [
      ringSpecFromName('coral-chain-alpha', { ...presets.small, generator: 'archipelago-v1' }).spec,
      ringSpecFromName('arch-bishop', { ...presets.bishop, generator: 'archipelago-v1' }).spec,
      ringSpecFromName('arch-great-seam', { ...presets.great, generator: 'archipelago-v1' }).spec,
    ];

    let sawDeepOcean = false;
    let sawShallowLagoon = false;
    let sawVolcanicPeak = false;
    let sawRimWall = false;

    for (const spec of specs) {
      const ctx = ringContext(spec);
      const lastTs0 = ctx.tilesAround0 - 1;
      const rimTu = Math.floor((ctx.halfWidthM * 0.97) / 64);

      for (const [level, ts, tu] of [
        [0, 0, 0],
        [0, lastTs0, 0],
        [0, ctx.tilesAround0, 0],
        [0, -1, 0],
        [0, 14, 0],
        [0, 32, 0],
        [0, 17, rimTu],
        [0, 17, -rimTu],
        [1, 3, -5],
        [3, 2, 4],
        // Level 5 (step=32 m, 2,048 m tile width) spans multiple Voronoi cells, hitting both
        // crescent coral atolls (breach + lagoon + motu) and volcanic caldera spires (dsin terraces + crater).
        [5, 0, 0],
        [5, 1, 0],
        [5, 2, 0],
        [5, 3, -1],
        [6, 1, 0],
        [9, 0, 0],
        [12, 0, 0],
      ] as const) {
        const { minH, maxH } = expectTileParity(ctx, level, ts, tu);
        if (minH < -30) sawDeepOcean = true;
        if (Math.abs(tu) < rimTu) {
          if (maxH > 120) sawVolcanicPeak = true;
          if (minH < -1 && maxH > -12) sawShallowLagoon = true;
        }
        if (Math.abs(tu) === rimTu && maxH > 50) sawRimWall = true;
      }

      // Exact s = 0 / C border parity on WASM output
      const tileLast = archipelagoV1Generator.generateTile(ctx, { level: 0, ts: lastTs0, tu: 0 });
      const tileZero = archipelagoV1Generator.generateTile(ctx, { level: 0, ts: 0, tu: 0 });
      for (let row = 1; row < TILE_HEIGHT_SAMPLES - 1; row++) {
        expect(tileLast.heights[row * TILE_HEIGHT_SAMPLES + 65]).toBeCloseTo(
          tileZero.heights[row * TILE_HEIGHT_SAMPLES + 1] ?? 0,
          4,
        );
      }
    }

    expect(sawDeepOcean).toBe(true);
    expect(sawShallowLagoon).toBe(true);
    expect(sawVolcanicPeak).toBe(true);
    expect(sawRimWall).toBe(true);
  });

  it('matches pure-TS across O’Neill cylinders (including islandThree non-power-of-two L7 ts = 2) and NaN / -0 edge cases', () => {
    const islandSpec = ringSpecFromName('arch-island3', {
      ...cylinderPresets.islandThree,
      generator: 'archipelago-v1',
    }).spec;
    const ramaSpec = ringSpecFromName('arch-rama', {
      ...cylinderPresets.rama,
      generator: 'archipelago-v1',
    }).spec;

    const islandCtx = ringContext(islandSpec);
    expect(islandCtx.tilesAround0).toBe(320);

    // Non-power-of-two coarse-LOD wrap: L7 step=128, 320 % 128 !== 0 -> ts=2 MUST stay distinct from ts=0!
    expectTileParity(islandCtx, 7, 0, 0);
    expectTileParity(islandCtx, 7, 2, 0);
    const l7Ts0 = archipelagoV1Generator.generateTile(islandCtx, { level: 7, ts: 0, tu: 0 });
    const l7Ts2 = archipelagoV1Generator.generateTile(islandCtx, { level: 7, ts: 2, tu: 0 });
    let maxL7Diff = 0;
    for (let i = 0; i < l7Ts0.heights.length; i++) {
      const d = Math.abs((l7Ts2.heights[i] ?? 0) - (l7Ts0.heights[i] ?? 0));
      if (d > maxL7Diff) maxL7Diff = d;
    }
    expect(maxL7Diff).toBeGreaterThan(5);

    const capTu = Math.floor((islandCtx.halfWidthM * 0.94) / 64);
    for (const [level, ts, tu] of [
      [0, 0, 0],
      [0, islandCtx.tilesAround0 - 1, 0],
      [0, 12, capTu],
      [0, 12, -capTu],
      [6, 0, 0],
      [6, 5, 0],
    ] as const) {
      expectTileParity(islandCtx, level, ts, tu);
    }

    const ramaCtx = ringContext(ramaSpec);
    expectTileParity(ramaCtx, 0, 0, 0);
    expectTileParity(ramaCtx, 0, ramaCtx.tilesAround0 - 1, 0);
    expectTileParity(ramaCtx, 2, 4, -3);

    // -0 coordinate parity
    expectTileParity(islandCtx, 0, -0, -0);

    // Non-finite tile coordinates throw RangeError identically
    expect(() =>
      archipelagoV1Generator.generateTile(islandCtx, { level: 0, ts: Number.NaN, tu: 0 }),
    ).toThrow(RangeError);
    expect(() =>
      archipelagoV1Generator.generateTile(islandCtx, {
        level: 0,
        ts: 0,
        tu: Number.POSITIVE_INFINITY,
      }),
    ).toThrow(RangeError);

    // Non-finite ctx.spec.radiusM falls back safely (including on cap boundary rows) and matches TS
    const nanRadiusCtx: RingContext = {
      ...islandCtx,
      spec: { ...islandCtx.spec, radiusM: Number.NaN },
    };
    for (const testTu of [0, capTu]) {
      setArchipelagoWasmDisabledForTest(false);
      const nanWasm = archipelagoV1Generator.generateTile(nanRadiusCtx, {
        level: 0,
        ts: 4,
        tu: testTu,
      });
      setArchipelagoWasmDisabledForTest(true);
      const nanTs = archipelagoV1Generator.generateTile(nanRadiusCtx, {
        level: 0,
        ts: 4,
        tu: testTu,
      });
      setArchipelagoWasmDisabledForTest(false);
      expect(nanWasm.heights).toEqual(nanTs.heights);
      expect(nanWasm.material).toEqual(nanTs.material);
      expect(
        Object.is(nanWasm.minH, nanTs.minH) || Math.abs(nanWasm.minH - nanTs.minH) <= 1e-12,
      ).toBe(true);
      expect(
        Object.is(nanWasm.maxH, nanTs.maxH) || Math.abs(nanWasm.maxH - nanTs.maxH) <= 1e-12,
      ).toBe(true);
    }

    // Zero-octave & runtime-guard fallback checks
    const zeroOct = evalArchipelagoTileWasm(islandCtx, 1, 0, 0, 0, 180, () => 0);
    expect(zeroOct).not.toBeNull();
    expect(zeroOct?.heights.length).toBe(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
    expect(evalArchipelagoTileWasm(islandCtx, 1, 0, 0, 12, Number.NaN, () => 0)).toBeNull();

    // Independent buffers across consecutive calls (no WASM linear memory aliasing)
    const first = archipelagoV1Generator.generateTile(islandCtx, { level: 0, ts: 0, tu: 0 });
    const snapshotH = new Float32Array(first.heights);
    const snapshotM = new Uint8Array(first.material);
    archipelagoV1Generator.generateTile(islandCtx, { level: 0, ts: 40, tu: 10 });
    expect(first.heights).toEqual(snapshotH);
    expect(first.material).toEqual(snapshotM);
  });

  it('meets Rule-9 10x normalisedMs L0 tile budget via @arcward/perfkit measureBudget', async () => {
    const ctx = ringContext(
      ringSpecFromName('coral-perf-wasm', { ...presets.small, generator: 'archipelago-v1' }).spec,
    );

    setArchipelagoWasmDisabledForTest(false);
    const wasmBudget = await measureBudget(
      () => archipelagoV1Generator.generateTile(ctx, { level: 0, ts: 14, tu: 0 }),
      { rounds: 5, warmups: 2 },
    );

    setArchipelagoWasmDisabledForTest(true);
    const tsBudget = await measureBudget(
      () => archipelagoV1Generator.generateTile(ctx, { level: 0, ts: 14, tu: 0 }),
      { rounds: 3, warmups: 1 },
    );
    setArchipelagoWasmDisabledForTest(false);

    const infoSpeedup = tsBudget.ms / Math.max(1e-6, wasmBudget.ms);
    console.info(
      `[archipelago-wasm] L0 tile: wasm=${wasmBudget.ms.toFixed(3)} ms (norm=${wasmBudget.normalisedMs.toFixed(3)} ms, factor=${wasmBudget.runnerFactor.toFixed(2)}) vs ts=${tsBudget.ms.toFixed(3)} ms (~${infoSpeedup.toFixed(1)}x info; real budget 2 ms, Rule-9 10x cap 20 ms)`,
    );

    // Rule-9 absolute normalisedMs cap only (real budget 2 ms -> 10x CI cap 20 ms; zero wall-clock ratio assertions).
    expect(wasmBudget.normalisedMs).toBeLessThan(20);
  });

  it('disposes cached WASM instance after 1,000 ms idle and re-instantiates with 0-ULP parity', () => {
    vi.useFakeTimers();
    const { spec } = ringSpecFromName('arch-idle-dispose', {
      ...presets.small,
      generator: 'archipelago-v1',
    });
    const ctx = ringContext(spec);
    const key = { level: 0, ts: 14, tu: 0 };

    setArchipelagoWasmDisabledForTest(true);
    const tsTile = archipelagoV1Generator.generateTile(ctx, key);
    setArchipelagoWasmDisabledForTest(false);

    const beforeIdle = archipelagoV1Generator.generateTile(ctx, key);
    expect(beforeIdle.heights).toEqual(tsTile.heights);
    expect(beforeIdle.material).toEqual(tsTile.material);

    const rt1 = getArchipelagoTileRuntime(ctx, 12);
    expect(rt1).not.toBeNull();
    vi.advanceTimersByTime(999);
    expect(getArchipelagoTileRuntime(ctx, 12)).toBe(rt1);

    vi.advanceTimersByTime(1);
    const rt2 = getArchipelagoTileRuntime(ctx, 12);
    expect(rt2).not.toBeNull();
    expect(rt2).not.toBe(rt1);

    disposeArchipelagoWasmInstance();
    const rt3 = getArchipelagoTileRuntime(ctx, 12);
    expect(rt3).not.toBeNull();
    expect(rt3).not.toBe(rt2);

    const afterIdle = archipelagoV1Generator.generateTile(ctx, key);
    expect(afterIdle.heights).toEqual(tsTile.heights);
    expect(afterIdle.material).toEqual(tsTile.material);
    expect(afterIdle.minH).toBe(tsTile.minH);
    expect(afterIdle.maxH).toBe(tsTile.maxH);
  });
});

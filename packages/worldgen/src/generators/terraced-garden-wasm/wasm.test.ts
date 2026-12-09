// Differential bit-exact / <= 1e-12 parity, pure-TS fallback, wat2wasm --check guard,
// and @arcward/perfkit measureBudget tests for `terraced-garden-kernel.wasm`
// (`terraced-garden-v1`, Paul Request #13, Refs #736, #2219).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TILE_HEIGHT_SAMPLES, TILE_MATERIAL_SAMPLES, tilesAround } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type RingContext, ringContext } from '../../context/ring-context.ts';
import { terracedGardenV1Generator } from '../terraced-garden-v1.ts';
import { resolveWat2Wasm } from './build.ts';
import { TERRACED_GARDEN_KERNEL_WASM_B64 } from './bytes.ts';
import {
  decodeTerracedGardenWasmBase64,
  evalTerracedGardenTileWasm,
  getTerracedGardenTileRuntime,
  getTerracedGardenWasmBytes,
  getTerracedGardenWasmModule,
  resetTerracedGardenWasmForTest,
  setTerracedGardenWasmDisabledForTest,
  TERRACED_GARDEN_WASM_MAX_PAGES,
} from './runtime.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));

function expectTileBitExact(ctx: RingContext, level: number, ts: number, tu: number): void {
  setTerracedGardenWasmDisabledForTest(false);
  const wasmTile = terracedGardenV1Generator.generateTile(ctx, { level, ts, tu });
  setTerracedGardenWasmDisabledForTest(true);
  const tsTile = terracedGardenV1Generator.generateTile(ctx, { level, ts, tu });
  setTerracedGardenWasmDisabledForTest(false);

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
  for (let i = 0; i < wasmTile.material.length; i++) {
    expect(wasmTile.material[i]).toBe(tsTile.material[i]);
  }
}

describe('terraced-garden-kernel WAT/WASM module for terraced-garden-v1 (#736)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    setTerracedGardenWasmDisabledForTest(false);
    resetTerracedGardenWasmForTest();
  });

  it('is valid, <= 4,096 B, <= 2 pages, zero-import, atob-free decoded, and matches build.ts --check', () => {
    const runtimeBytes = getTerracedGardenWasmBytes();
    const diskBytes = new Uint8Array(readFileSync(join(wasmDir, 'terraced-garden-kernel.wasm')));
    expect(runtimeBytes.byteLength).toBeGreaterThan(0);
    expect(runtimeBytes.byteLength).toBeLessThanOrEqual(4096);
    expect(Buffer.compare(runtimeBytes, diskBytes)).toBe(0);

    const decodedLut = decodeTerracedGardenWasmBase64(TERRACED_GARDEN_KERNEL_WASM_B64);
    const decodedBuf = Buffer.from(TERRACED_GARDEN_KERNEL_WASM_B64, 'base64');
    expect(Buffer.compare(decodedLut, decodedBuf)).toBe(0);
    expect(Buffer.compare(runtimeBytes, decodedBuf)).toBe(0);

    expect(WebAssembly.validate(runtimeBytes)).toBe(true);
    const mod = getTerracedGardenWasmModule();
    expect(mod).not.toBeNull();
    if (mod) {
      expect(WebAssembly.Module.imports(mod)).toEqual([]);
    }

    const ctx = ringContext(
      ringSpecFromName('garden-mem', { ...presets.bishop, generator: 'terraced-garden-v1' }).spec,
    );
    const rt = getTerracedGardenTileRuntime(ctx, 12);
    expect(rt).not.toBeNull();
    if (rt) {
      expect(rt.exports.mem.buffer.byteLength).toBeLessThanOrEqual(
        TERRACED_GARDEN_WASM_MAX_PAGES * 65_536,
      );
    }

    if (resolveWat2Wasm() !== null) {
      execFileSync(process.execPath, [join(wasmDir, 'build.ts'), '--check'], { stdio: 'pipe' });
    }
  });

  it('falls back transparently to pure TS when WebAssembly is undefined or dynamic compile throws', () => {
    const { spec } = ringSpecFromName('garden-no-wasm', {
      ...presets.bishop,
      generator: 'terraced-garden-v1',
    });
    const ctx = ringContext(spec);
    const baseline = terracedGardenV1Generator.generateTile(ctx, { level: 0, ts: 5, tu: 3 });

    resetTerracedGardenWasmForTest();
    vi.stubGlobal('WebAssembly', undefined);
    expect(getTerracedGardenWasmModule()).toBeNull();
    expect(getTerracedGardenTileRuntime(ctx, 12)).toBeNull();

    const noWasmTile = terracedGardenV1Generator.generateTile(ctx, { level: 0, ts: 5, tu: 3 });
    expect(noWasmTile.heights).toEqual(baseline.heights);
    expect(noWasmTile.material).toEqual(baseline.material);
    expect(Object.is(noWasmTile.minH, baseline.minH)).toBe(true);
    expect(Object.is(noWasmTile.maxH, baseline.maxH)).toBe(true);

    resetTerracedGardenWasmForTest();
    vi.stubGlobal('WebAssembly', {
      ...WebAssembly,
      Module: () => {
        throw new Error('CSP disallowed');
      },
    });
    const cspTile = terracedGardenV1Generator.generateTile(ctx, { level: 0, ts: 5, tu: 3 });
    expect(cspTile.heights).toEqual(baseline.heights);
    expect(cspTile.material).toEqual(baseline.material);
  });

  it('matches pure-TS bit-for-bit across small, bishop, great, islandThree, rama, odd builderPeriodS, seams, rim/cap walls, and levels 0..12', () => {
    const specs = [
      ringSpecFromName('tg-small', { ...presets.small, generator: 'terraced-garden-v1' }).spec,
      ringSpecFromName('tg-bishop', { ...presets.bishop, generator: 'terraced-garden-v1' }).spec,
      ringSpecFromName('tg-great', { ...presets.great, generator: 'terraced-garden-v1' }).spec,
      ringSpecFromName('tg-island3', {
        ...cylinderPresets.islandThree,
        generator: 'terraced-garden-v1',
      }).spec,
      ringSpecFromName('tg-rama', {
        ...cylinderPresets.rama,
        generator: 'terraced-garden-v1',
      }).spec,
    ];

    for (const spec of specs) {
      const ctx = ringContext(spec);
      const lastTs0 = ctx.tilesAround0 - 1;
      const rimTu = Math.floor((ctx.halfWidthM * 0.96) / 64);
      const midTu = Math.floor((ctx.halfWidthM * 0.48) / 64);

      expectTileBitExact(ctx, 0, 0, 0);
      expectTileBitExact(ctx, 0, lastTs0, 0);
      expectTileBitExact(ctx, 0, -1, -rimTu);
      expectTileBitExact(ctx, 0, 7, rimTu);
      expectTileBitExact(ctx, 0, 12, midTu);
      expectTileBitExact(ctx, 1, 2, -3);
      expectTileBitExact(ctx, 2, 1, 4);
      expectTileBitExact(ctx, 3, 0, -1);
      expectTileBitExact(ctx, 5, 1, 0);
      expectTileBitExact(ctx, 7, 2, 0);
      expectTileBitExact(ctx, 9, 0, 0);
      expectTileBitExact(ctx, 12, 0, 0);
    }

    // Odd builderPeriodS = 7 seam regression (#2723) and non-zero level loop 0..12
    const bishopCtx = ringContext(
      ringSpecFromName('tg-odd7', { ...presets.bishop, generator: 'terraced-garden-v1' }).spec,
    );
    const oddCtx: RingContext = {
      ...bishopCtx,
      builderPeriodS: 7,
      builderOctaves: { ...bishopCtx.builderOctaves, firstPeriodX: 7 },
    };
    const t0 = tilesAround(0, bishopCtx.spec.circumferenceM);
    for (let lvl = 0; lvl <= 12; lvl++) {
      expectTileBitExact(oddCtx, lvl, lvl === 0 ? t0 - 1 : 0, 0);
    }

    // Verify s = 0 / C boundary matches across WASM and TS for non-PoT islandThree (tilesAround0 = 320, L7 ts = 2).
    const islandCtx = ringContext(
      ringSpecFromName('tg-i3-l7', {
        ...cylinderPresets.islandThree,
        generator: 'terraced-garden-v1',
      }).spec,
    );
    setTerracedGardenWasmDisabledForTest(false);
    const tile0Wasm = terracedGardenV1Generator.generateTile(islandCtx, { level: 7, ts: 0, tu: 0 });
    const tile2Wasm = terracedGardenV1Generator.generateTile(islandCtx, { level: 7, ts: 2, tu: 0 });
    expectTileBitExact(islandCtx, 7, 0, 0);
    expectTileBitExact(islandCtx, 7, 2, 0);
    let l7MaxDiff = 0;
    for (let i = 0; i < tile0Wasm.heights.length; i++) {
      const d = Math.abs((tile2Wasm.heights[i] ?? 0) - (tile0Wasm.heights[i] ?? 0));
      if (d > l7MaxDiff) l7MaxDiff = d;
    }
    expect(l7MaxDiff).toBeGreaterThan(1e-2);
  });

  it('guards NaN and -0 inputs safely without crashing WASM runtime', () => {
    const ctx = ringContext(
      ringSpecFromName('tg-guards', { ...presets.bishop, generator: 'terraced-garden-v1' }).spec,
    );
    expect(evalTerracedGardenTileWasm(ctx, Number.NaN, 0, 1, 12, 300, 12, -27)).toBeNull();
    expect(evalTerracedGardenTileWasm(ctx, 0, Number.NaN, 1, 12, 300, 12, -27)).toBeNull();
    expect(
      evalTerracedGardenTileWasm(ctx, 0, 0, 1, 12, Number.POSITIVE_INFINITY, 12, -27),
    ).toBeNull();

    // -0 coordinates stay exact bit-for-bit with pure TS.
    const negZeroRes = evalTerracedGardenTileWasm(ctx, -0, -0, 1, 12, 300, 12, -27);
    expect(negZeroRes).not.toBeNull();
    expectTileBitExact(ctx, 0, -0, -0);
  });

  it('returns independent height and material buffers across consecutive generateTile calls', () => {
    const ctx = ringContext(
      ringSpecFromName('tg-indep', { ...presets.bishop, generator: 'terraced-garden-v1' }).spec,
    );
    const first = terracedGardenV1Generator.generateTile(ctx, { level: 0, ts: 0, tu: 0 });
    const snapshot = new Float32Array(first.heights);
    const snapshotMat = new Uint8Array(first.material);

    terracedGardenV1Generator.generateTile(ctx, { level: 0, ts: 14, tu: 6 });
    expect(first.heights).toEqual(snapshot);
    expect(first.material).toEqual(snapshotMat);
  });

  it('passes Rule-9 10x tileGenMs budget (200 ms) and logs L0 timing alongside pure TS', async () => {
    const ctx = ringContext(
      ringSpecFromName('tg-perf', { ...presets.bishop, generator: 'terraced-garden-v1' }).spec,
    );

    setTerracedGardenWasmDisabledForTest(false);
    const wasmBudget = await measureBudget(
      () => terracedGardenV1Generator.generateTile(ctx, { level: 0, ts: 5, tu: 3 }),
      { rounds: 5, warmups: 2 },
    );

    setTerracedGardenWasmDisabledForTest(true);
    const tsBudget = await measureBudget(
      () => terracedGardenV1Generator.generateTile(ctx, { level: 0, ts: 5, tu: 3 }),
      { rounds: 3, warmups: 1 },
    );
    setTerracedGardenWasmDisabledForTest(false);

    console.log(
      `[terraced-garden-wasm] L0 tile: wasm=${wasmBudget.ms.toFixed(3)} ms (norm=${wasmBudget.normalisedMs.toFixed(3)} ms) vs ts=${tsBudget.ms.toFixed(3)} ms`,
    );

    // Real budget: 20 ms -> Rule-9 10x CI cap = 200 ms.
    expect(wasmBudget.normalisedMs).toBeLessThan(200);
  });
});

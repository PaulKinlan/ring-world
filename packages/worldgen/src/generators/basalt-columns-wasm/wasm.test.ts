// Differential bit-exact / <= 1e-12 parity, pure-TS fallback, wat2wasm --check guard,
// and @arcward/perfkit measureBudget tests for `basalt-columns-kernel.wasm`
// (`basalt-columns-v1`, Refs #736, #2219).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TILE_BASE_M, TILE_HEIGHT_SAMPLES, TILE_MATERIAL_SAMPLES } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type RingContext, ringContext } from '../../context/ring-context.ts';
import { basaltColumnsV1Generator } from '../basalt-columns-v1.ts';
import { resolveWat2Wasm } from './build.ts';
import { BASALT_COLUMNS_KERNEL_WASM_B64 } from './bytes.ts';
import {
  BASALT_COLUMNS_WASM_MAX_PAGES,
  decodeBasaltColumnsWasmBase64,
  evalBasaltColumnsTileWasm,
  getBasaltColumnsTileRuntime,
  getBasaltColumnsWasmBytes,
  getBasaltColumnsWasmModule,
  resetBasaltColumnsWasmForTest,
  setBasaltColumnsWasmDisabledForTest,
} from './runtime.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));

function stripWatComments(src: string): string {
  return src.replace(/;;.*$/gm, '');
}

interface ParitySummary {
  minH: number;
  maxH: number;
  hasWater: boolean;
  hasSand: boolean;
  hasRock: boolean;
  hasGrass: boolean;
}

function expectTileParity(ctx: RingContext, level: number, ts: number, tu: number): ParitySummary {
  setBasaltColumnsWasmDisabledForTest(false);
  const wasmTile = basaltColumnsV1Generator.generateTile(ctx, { level, ts, tu });
  setBasaltColumnsWasmDisabledForTest(true);
  const tsTile = basaltColumnsV1Generator.generateTile(ctx, { level, ts, tu });
  setBasaltColumnsWasmDisabledForTest(false);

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
  let hasSand = false;
  let hasRock = false;
  let hasGrass = false;
  const ids = ctx.materialIds;
  for (let i = 0; i < wasmTile.material.length; i++) {
    const m = wasmTile.material[i];
    expect(m).toBe(tsTile.material[i]);
    if (m === ids.water) hasWater = true;
    if (m === ids.sand) hasSand = true;
    if (m === ids.rock) hasRock = true;
    if (m === ids.grass) hasGrass = true;
  }

  return {
    minH: wasmTile.minH,
    maxH: wasmTile.maxH,
    hasWater,
    hasSand,
    hasRock,
    hasGrass,
  };
}

describe('basalt-columns-kernel WAT/WASM module for basalt-columns-v1 (Refs #736, #2219)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    setBasaltColumnsWasmDisabledForTest(false);
    resetBasaltColumnsWasmForTest();
  });

  it('is valid, <= 4,096 B, zero-import, static <= 2-page memory (0 memory.grow), LUT-decoded, and passes --check', () => {
    const watSrc = readFileSync(join(wasmDir, 'basalt-columns-kernel.wat'), 'utf8');
    expect(stripWatComments(watSrc)).not.toContain('memory.grow');

    const runtimeBytes = getBasaltColumnsWasmBytes();
    const diskBytes = new Uint8Array(readFileSync(join(wasmDir, 'basalt-columns-kernel.wasm')));
    expect(runtimeBytes.byteLength).toBeGreaterThan(0);
    expect(runtimeBytes.byteLength).toBeLessThanOrEqual(4096);
    expect(Buffer.compare(runtimeBytes, diskBytes)).toBe(0);

    const decodedLut = decodeBasaltColumnsWasmBase64(BASALT_COLUMNS_KERNEL_WASM_B64);
    const decodedBuf = Buffer.from(BASALT_COLUMNS_KERNEL_WASM_B64, 'base64');
    expect(Buffer.compare(decodedLut, decodedBuf)).toBe(0);
    expect(Buffer.compare(runtimeBytes, decodedBuf)).toBe(0);

    expect(WebAssembly.validate(runtimeBytes)).toBe(true);
    const mod = getBasaltColumnsWasmModule();
    expect(mod).not.toBeNull();
    if (mod) {
      expect(WebAssembly.Module.imports(mod)).toEqual([]);
    }

    const ctx = ringContext(
      ringSpecFromName('basalt-mem-check', {
        ...presets.small,
        generator: 'basalt-columns-v1',
      }).spec,
    );
    const rt = getBasaltColumnsTileRuntime(ctx, 12);
    expect(rt).not.toBeNull();
    if (rt) {
      expect(rt.exports.mem.buffer.byteLength).toBeLessThanOrEqual(
        BASALT_COLUMNS_WASM_MAX_PAGES * 65_536,
      );
    }

    if (resolveWat2Wasm() !== null) {
      execFileSync(process.execPath, [join(wasmDir, 'build.ts'), '--check'], { stdio: 'pipe' });
    }
  });

  it('falls back cleanly to pure TS when WebAssembly is unavailable', () => {
    const spec = ringSpecFromName('basalt-fallback', {
      ...presets.small,
      generator: 'basalt-columns-v1',
    }).spec;
    const ctx = ringContext(spec);

    const wasmTile = basaltColumnsV1Generator.generateTile(ctx, { level: 0, ts: 2, tu: 1 });
    resetBasaltColumnsWasmForTest();
    vi.stubGlobal('WebAssembly', undefined);
    expect(getBasaltColumnsWasmModule()).toBeNull();
    const fallbackTile = basaltColumnsV1Generator.generateTile(ctx, { level: 0, ts: 2, tu: 1 });

    expect(fallbackTile.heights).toEqual(wasmTile.heights);
    expect(fallbackTile.material).toEqual(wasmTile.material);
    expect(fallbackTile.minH).toBe(wasmTile.minH);
    expect(fallbackTile.maxH).toBe(wasmTile.maxH);
  });

  it('matches pure-TS 0-ULP across open rings (sea stacks, headlands, plateaus, seams, presets.great)', () => {
    const bishopCtx = ringContext(
      ringSpecFromName('basalt-bishop', {
        ringClass: 'bishop',
        generator: 'basalt-columns-v1',
      }).spec,
    );
    const smallCtx = ringContext(
      ringSpecFromName('basalt-small', {
        ...presets.small,
        generator: 'basalt-columns-v1',
      }).spec,
    );
    const mediumCtx = ringContext(
      ringSpecFromName('basalt-medium', {
        ...presets.medium,
        generator: 'basalt-columns-v1',
      }).spec,
    );
    const greatCtx = ringContext(
      ringSpecFromName('basalt-great', {
        ...presets.great,
        generator: 'basalt-columns-v1',
      }).spec,
    );

    const coastTu = Math.floor((bishopCtx.halfWidthM * 0.34) / TILE_BASE_M);
    const headlandTu = Math.floor((bishopCtx.halfWidthM * 0.85) / TILE_BASE_M);
    let anyRock = false;
    let anyWater = false;
    let anyGrass = false;
    for (const [level, ts, tu] of [
      [0, 0, 0],
      [0, bishopCtx.tilesAround0 - 1, coastTu],
      [0, 0, coastTu],
      [0, 6, -coastTu],
      [0, 6, headlandTu],
      [0, 6, -headlandTu],
      [3, 2, 1],
      [8, 0, 0],
    ] as const) {
      const s = expectTileParity(bishopCtx, level, ts, tu);
      if (s.hasRock) anyRock = true;
      if (s.hasWater) anyWater = true;
      if (s.hasGrass) anyGrass = true;
    }
    expect(anyWater).toBe(true);
    expect(anyRock).toBe(true);
    expect(anyGrass).toBe(true);

    // Non-zero builderBandPhase + odd builderPeriodS parity
    const altCtx: RingContext = {
      ...bishopCtx,
      builderPeriodS: 9,
      builderBandPhase: 1.4,
      builderOctaves: { ...bishopCtx.builderOctaves, firstPeriodX: 9 },
    };
    expectTileParity(altCtx, 0, altCtx.tilesAround0 - 1, coastTu);
    expectTileParity(altCtx, 0, 0, coastTu);

    for (const ctx of [smallCtx, mediumCtx, greatCtx]) {
      const ctxCoastTu = Math.floor((ctx.halfWidthM * 0.34) / TILE_BASE_M);
      const ctxHeadTu = Math.floor((ctx.halfWidthM * 0.85) / TILE_BASE_M);
      expectTileParity(ctx, 0, 0, 0);
      expectTileParity(ctx, 0, ctx.tilesAround0 - 1, ctxCoastTu);
      expectTileParity(ctx, 0, 5, ctxHeadTu);
      expectTileParity(ctx, 6, 1, -1);
    }
  });

  it('matches pure-TS 0-ULP across closed cylinders, guards, and buffer independence', () => {
    const cylPresetList = Object.values(cylinderPresets);
    const cylSpecA = ringSpecFromName('basalt-cyl-a', {
      ...cylinderPresets.islandThree,
      generator: 'basalt-columns-v1',
    }).spec;
    const altCylPreset =
      cylPresetList.find((p) => p !== cylinderPresets.islandThree) ?? cylPresetList[0];
    const cylSpecB = ringSpecFromName('basalt-cyl-b', {
      ...altCylPreset,
      generator: 'basalt-columns-v1',
    }).spec;

    const cylCtxA = ringContext(cylSpecA);
    const cylCoastTu = Math.floor((cylCtxA.halfWidthM * 0.34) / TILE_BASE_M);
    const cylHeadTu = Math.floor((cylCtxA.halfWidthM * 0.85) / TILE_BASE_M);

    for (const [level, ts, tu] of [
      [0, 0, 0],
      [0, cylCtxA.tilesAround0 - 1, cylCoastTu],
      [0, 8, cylHeadTu],
      [0, 8, -cylHeadTu],
      [6, 0, 0],
      [6, 5, 0],
      [7, 0, 0],
      [7, 2, 0],
    ] as const) {
      expectTileParity(cylCtxA, level, ts, tu);
    }

    const cylCtxB = ringContext(cylSpecB);
    expectTileParity(cylCtxB, 0, 0, 0);
    expectTileParity(cylCtxB, 0, cylCtxB.tilesAround0 - 1, 0);
    expectTileParity(cylCtxB, 2, 4, -3);

    // -0 coordinate parity
    expectTileParity(cylCtxA, 0, -0, -0);

    // Non-finite tile coordinates throw RangeError identically
    expect(() =>
      basaltColumnsV1Generator.generateTile(cylCtxA, { level: 0, ts: Number.NaN, tu: 0 }),
    ).toThrow(RangeError);
    expect(() =>
      basaltColumnsV1Generator.generateTile(cylCtxA, {
        level: 0,
        ts: 0,
        tu: Number.POSITIVE_INFINITY,
      }),
    ).toThrow(RangeError);

    // Non-finite ctx.spec.radiusM falls back safely and matches TS
    const nanRadiusCtx: RingContext = {
      ...cylCtxA,
      spec: { ...cylCtxA.spec, radiusM: Number.NaN },
    };
    for (const testTu of [0, cylHeadTu]) {
      setBasaltColumnsWasmDisabledForTest(false);
      const nanWasm = basaltColumnsV1Generator.generateTile(nanRadiusCtx, {
        level: 0,
        ts: 4,
        tu: testTu,
      });
      setBasaltColumnsWasmDisabledForTest(true);
      const nanTs = basaltColumnsV1Generator.generateTile(nanRadiusCtx, {
        level: 0,
        ts: 4,
        tu: testTu,
      });
      setBasaltColumnsWasmDisabledForTest(false);
      expect(nanWasm.heights).toEqual(nanTs.heights);
      expect(nanWasm.material).toEqual(nanTs.material);
      expect(
        Object.is(nanWasm.minH, nanTs.minH) || Math.abs(nanWasm.minH - nanTs.minH) <= 1e-12,
      ).toBe(true);
      expect(
        Object.is(nanWasm.maxH, nanTs.maxH) || Math.abs(nanWasm.maxH - nanTs.maxH) <= 1e-12,
      ).toBe(true);
    }

    // Zero-octave & runtime-guard checks
    const zeroOct = evalBasaltColumnsTileWasm(cylCtxA, 1, 0, 0, 0, 100, 8, 24);
    expect(zeroOct).not.toBeNull();
    expect(zeroOct?.heights.length).toBe(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
    expect(evalBasaltColumnsTileWasm(cylCtxA, 1, 0, 0, 12, Number.NaN, 8, 24)).toBeNull();
    expect(evalBasaltColumnsTileWasm(cylCtxA, 1, 0, 0, 12, 100, 8, -1)).toBeNull();

    // Independent buffers across consecutive calls
    const first = basaltColumnsV1Generator.generateTile(cylCtxA, { level: 0, ts: 0, tu: 0 });
    const snapshotH = new Float32Array(first.heights);
    const snapshotM = new Uint8Array(first.material);
    basaltColumnsV1Generator.generateTile(cylCtxA, { level: 0, ts: 40, tu: cylHeadTu });
    expect(first.heights).toEqual(snapshotH);
    expect(first.material).toEqual(snapshotM);
  });

  it('meets Rule-9 10x normalisedMs L0 tile budget via @arcward/perfkit measureBudget', async () => {
    const ctx = ringContext(
      ringSpecFromName('basalt-perf-wasm', {
        ...presets.small,
        generator: 'basalt-columns-v1',
      }).spec,
    );

    setBasaltColumnsWasmDisabledForTest(false);
    const wasmBudget = await measureBudget(
      () => basaltColumnsV1Generator.generateTile(ctx, { level: 0, ts: 6, tu: 2 }),
      { rounds: 5, warmups: 2 },
    );

    setBasaltColumnsWasmDisabledForTest(true);
    const tsBudget = await measureBudget(
      () => basaltColumnsV1Generator.generateTile(ctx, { level: 0, ts: 6, tu: 2 }),
      { rounds: 3, warmups: 1 },
    );
    setBasaltColumnsWasmDisabledForTest(false);

    const infoSpeedup = tsBudget.ms / Math.max(1e-6, wasmBudget.ms);
    console.info(
      `[basalt-columns-wasm] L0 tile: wasm=${wasmBudget.ms.toFixed(3)} ms (norm=${wasmBudget.normalisedMs.toFixed(3)} ms, factor=${wasmBudget.runnerFactor.toFixed(2)}) vs ts=${tsBudget.ms.toFixed(3)} ms (~${infoSpeedup.toFixed(1)}x info; real budget 2 ms, Rule-9 10x cap 20 ms)`,
    );

    // Rule-9 absolute normalisedMs cap only (real budget 2 ms -> 10x CI cap 20 ms; zero wall-clock ratio assertions).
    expect(wasmBudget.normalisedMs).toBeLessThan(20);
  });
});

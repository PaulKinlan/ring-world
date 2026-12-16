// Differential bit-exact / <= 1e-12 parity, pure-TS fallback, wat2wasm --check guard,
// and @arcward/perfkit measureBudget tests for `fist-of-god-kernel.wasm`
// (`fist-of-god-v1`, Refs #736, #2219).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TILE_BASE_M, TILE_HEIGHT_SAMPLES, TILE_MATERIAL_SAMPLES } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type RingContext, ringContext } from '../../context/ring-context.ts';
import { fistOfGodV1Generator } from '../fist-of-god-v1.ts';
import { resolveWat2Wasm } from './build.ts';
import { FIST_OF_GOD_KERNEL_WASM_B64 } from './bytes.ts';
import {
  decodeFistOfGodWasmBase64,
  evalFistOfGodTileWasm,
  FIST_OF_GOD_WASM_MAX_PAGES,
  getFistOfGodTileRuntime,
  getFistOfGodResidentBytes,
  getFistOfGodWasmBytes,
  getFistOfGodWasmModule,
  resetFistOfGodWasmForTest,
  setFistOfGodWasmDisabledForTest,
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
  hasGrass: boolean;
  hasRock: boolean;
  hasSnow: boolean;
  hasFoundation: boolean;
}

function expectTileParity(ctx: RingContext, level: number, ts: number, tu: number): ParitySummary {
  setFistOfGodWasmDisabledForTest(false);
  const wasmTile = fistOfGodV1Generator.generateTile(ctx, { level, ts, tu });
  setFistOfGodWasmDisabledForTest(true);
  const tsTile = fistOfGodV1Generator.generateTile(ctx, { level, ts, tu });
  setFistOfGodWasmDisabledForTest(false);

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
  let hasGrass = false;
  let hasRock = false;
  let hasSnow = false;
  let hasFoundation = false;
  const ids = ctx.materialIds;
  for (let i = 0; i < wasmTile.material.length; i++) {
    const m = wasmTile.material[i];
    expect(m).toBe(tsTile.material[i]);
    if (m === ids.water) hasWater = true;
    if (m === ids.sand) hasSand = true;
    if (m === ids.grass) hasGrass = true;
    if (m === ids.rock) hasRock = true;
    if (m === ids.snow) hasSnow = true;
    if (m === ids.foundation) hasFoundation = true;
  }

  return {
    minH: wasmTile.minH,
    maxH: wasmTile.maxH,
    hasWater,
    hasSand,
    hasGrass,
    hasRock,
    hasSnow,
    hasFoundation,
  };
}

describe('fist-of-god-kernel WAT/WASM module for fist-of-god-v1 (Refs #736, #2219)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    setFistOfGodWasmDisabledForTest(false);
    resetFistOfGodWasmForTest();
  });

  it('is valid, <= 4,096 B, zero-import, static <= 2-page memory (0 memory.grow), LUT-decoded, and passes --check', () => {
    const watSrc = readFileSync(join(wasmDir, 'fist-of-god-kernel.wat'), 'utf8');
    const code = stripWatComments(watSrc);
    expect(code).not.toContain('memory.grow');
    expect(code.match(/\bf64x2\.(?:mul|add|sub)\b/g)?.length ?? 0).toBeGreaterThan(0);
    expect(code.match(/\.relaxed_/g) ?? []).toHaveLength(0);

    const runtimeBytes = getFistOfGodWasmBytes();
    const diskBytes = new Uint8Array(readFileSync(join(wasmDir, 'fist-of-god-kernel.wasm')));
    expect(runtimeBytes.byteLength).toBeGreaterThan(0);
    expect(runtimeBytes.byteLength).toBeLessThanOrEqual(4096);
    expect(Buffer.compare(runtimeBytes, diskBytes)).toBe(0);

    const decodedLut = decodeFistOfGodWasmBase64(FIST_OF_GOD_KERNEL_WASM_B64);
    const decodedBuf = Buffer.from(FIST_OF_GOD_KERNEL_WASM_B64, 'base64');
    expect(Buffer.compare(decodedLut, decodedBuf)).toBe(0);
    expect(Buffer.compare(runtimeBytes, decodedBuf)).toBe(0);

    expect(WebAssembly.validate(runtimeBytes)).toBe(true);
    const mod = getFistOfGodWasmModule();
    expect(mod).not.toBeNull();
    if (mod) {
      expect(WebAssembly.Module.imports(mod)).toEqual([]);
    }

    const ctx = ringContext(
      ringSpecFromName('fist-mem-check', { ...presets.small, generator: 'fist-of-god-v1' }).spec,
    );
    const rt = getFistOfGodTileRuntime(ctx, 12);
    expect(rt).not.toBeNull();
    if (rt) {
      expect(rt.exports.mem.buffer.byteLength).toBeLessThanOrEqual(
        FIST_OF_GOD_WASM_MAX_PAGES * 65_536,
      );
    }

    if (resolveWat2Wasm() !== null) {
      execFileSync(process.execPath, [join(wasmDir, 'build.ts'), '--check'], { stdio: 'pipe' });
    }
  });

  it('renews the idle deadline and regenerates the same tile after release', () => {
    vi.useFakeTimers();
    try {
      const ctx = ringContext(
        ringSpecFromName('fist-idle', { ...presets.small, generator: 'fist-of-god-v1' }).spec,
      );
      expectTileParity(ctx, 0, 17, 0);
      const first = getFistOfGodTileRuntime(ctx, 12);
      expect(() => first?.exports.mem.grow(1)).toThrow(RangeError);
      vi.advanceTimersByTime(900);
      expectTileParity(ctx, 3, 2, 0);
      vi.advanceTimersByTime(999);
      expect(getFistOfGodResidentBytes()).toBe(131072);
      vi.advanceTimersByTime(1);
      expect(getFistOfGodResidentBytes()).toBe(0);
      expectTileParity(ctx, 0, 17, 0);
      expect(getFistOfGodResidentBytes()).toBe(131072);
      expect(getFistOfGodTileRuntime(ctx, 12)).not.toBe(first);
    } finally {
      resetFistOfGodWasmForTest();
      vi.useRealTimers();
    }
  });

  it('falls back cleanly to pure TS when WebAssembly is unavailable', () => {
    const spec = ringSpecFromName('fist-fallback', {
      ...presets.small,
      generator: 'fist-of-god-v1',
    }).spec;
    const ctx = ringContext(spec);

    const wasmTile = fistOfGodV1Generator.generateTile(ctx, { level: 0, ts: 2, tu: 0 });
    resetFistOfGodWasmForTest();
    vi.stubGlobal('WebAssembly', undefined);
    expect(getFistOfGodWasmModule()).toBeNull();
    const fallbackTile = fistOfGodV1Generator.generateTile(ctx, { level: 0, ts: 2, tu: 0 });

    expect(fallbackTile.heights).toEqual(wasmTile.heights);
    expect(fallbackTile.material).toEqual(wasmTile.material);
    expect(fallbackTile.minH).toBe(wasmTile.minH);
    expect(fallbackTile.maxH).toBe(wasmTile.maxH);
  });

  it('matches pure-TS 0-ULP across open rings (interior + rim flanks, spire summit, seams, presets.great)', () => {
    const bishopCtx = ringContext(
      ringSpecFromName('fist-bishop', { ringClass: 'bishop', generator: 'fist-of-god-v1' }).spec,
    );
    const smallCtx = ringContext(
      ringSpecFromName('fist-small', { ...presets.small, generator: 'fist-of-god-v1' }).spec,
    );
    const mediumCtx = ringContext(
      ringSpecFromName('fist-medium', { ...presets.medium, generator: 'fist-of-god-v1' }).spec,
    );
    const greatCtx = ringContext(
      ringSpecFromName('fist-great', { ...presets.great, generator: 'fist-of-god-v1' }).spec,
    );

    // Impact sector center tile at u = 0 to exercise central spire, summit scar, rock, snow, grass.
    const impactCount = Math.max(
      2,
      Math.min(10, Math.floor(Math.max(2, bishopCtx.builderPeriodS) * 0.5)),
    );
    const phaseShift = (((bishopCtx.builderBandPhase / (2 * Math.PI)) % 1) + 1) % 1;
    const centerSNorm = ((((0.5 - phaseShift) / impactCount) % 1) + 1) % 1;
    const centerTs = Math.floor((centerSNorm * bishopCtx.spec.circumferenceM) / TILE_BASE_M);
    const summitSummary = expectTileParity(bishopCtx, 0, centerTs, 0);
    expect(summitSummary.maxH).toBeGreaterThan(1_000);
    expect(summitSummary.hasRock || summitSummary.hasSnow || summitSummary.hasFoundation).toBe(
      true,
    );

    // Circumferential seam + interior + rim flank (fieldsOnly=1 path) across LOD levels
    const rimTu = Math.floor((bishopCtx.halfWidthM * 0.85) / TILE_BASE_M);
    for (const [level, ts, tu] of [
      [0, 0, 0],
      [0, bishopCtx.tilesAround0 - 1, 0],
      [0, 7, rimTu],
      [0, 7, -rimTu],
      [4, 2, 1],
      [8, 0, 0],
    ] as const) {
      expectTileParity(bishopCtx, level, ts, tu);
    }

    // Odd builderPeriodS seam + non-zero phase parity
    const oddCtx: RingContext = {
      ...bishopCtx,
      builderPeriodS: 7,
      builderBandPhase: 1.25,
      builderOctaves: { ...bishopCtx.builderOctaves, firstPeriodX: 7 },
    };
    expectTileParity(oddCtx, 0, oddCtx.tilesAround0 - 1, 0);
    expectTileParity(oddCtx, 0, 0, 0);
    expectTileParity(oddCtx, 0, 5, rimTu);

    for (const ctx of [smallCtx, mediumCtx, greatCtx]) {
      const ctxRimTu = Math.floor((ctx.halfWidthM * 0.8) / TILE_BASE_M);
      expectTileParity(ctx, 0, 0, 0);
      expectTileParity(ctx, 0, ctx.tilesAround0 - 1, 0);
      expectTileParity(ctx, 0, 3, ctxRimTu);
      expectTileParity(ctx, 6, 1, -1);
    }
  });

  it('matches pure-TS 0-ULP across closed cylinders (incl. L7 ts=2), guards, and buffer independence', () => {
    const cylPresetList = Object.values(cylinderPresets);
    const cylSpecA = ringSpecFromName('fist-cyl-a', {
      ...cylinderPresets.islandThree,
      generator: 'fist-of-god-v1',
    }).spec;
    const altCylPreset =
      cylPresetList.find((p) => p !== cylinderPresets.islandThree) ?? cylPresetList[0];
    const cylSpecB = ringSpecFromName('fist-cyl-b', {
      ...altCylPreset,
      generator: 'fist-of-god-v1',
    }).spec;

    const cylCtxA = ringContext(cylSpecA);
    expect(cylCtxA.tilesAround0).toBe(320);

    // Non-power-of-two coarse-LOD parity on L7 ts=0 and ts=2
    expectTileParity(cylCtxA, 7, 0, 0);
    expectTileParity(cylCtxA, 7, 2, 0);

    const capTu = Math.floor((cylCtxA.halfWidthM * 0.88) / TILE_BASE_M);
    for (const [level, ts, tu] of [
      [0, 0, 0],
      [0, cylCtxA.tilesAround0 - 1, 0],
      [0, 12, capTu],
      [0, 12, -capTu],
      [6, 0, 0],
      [6, 5, 0],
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
      fistOfGodV1Generator.generateTile(cylCtxA, { level: 0, ts: Number.NaN, tu: 0 }),
    ).toThrow(RangeError);
    expect(() =>
      fistOfGodV1Generator.generateTile(cylCtxA, {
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
    for (const testTu of [0, capTu]) {
      setFistOfGodWasmDisabledForTest(false);
      const nanWasm = fistOfGodV1Generator.generateTile(nanRadiusCtx, {
        level: 0,
        ts: 4,
        tu: testTu,
      });
      setFistOfGodWasmDisabledForTest(true);
      const nanTs = fistOfGodV1Generator.generateTile(nanRadiusCtx, {
        level: 0,
        ts: 4,
        tu: testTu,
      });
      setFistOfGodWasmDisabledForTest(false);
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
    const zeroOct = evalFistOfGodTileWasm(cylCtxA, 1, 0, 0, 0, 120, 4);
    expect(zeroOct).not.toBeNull();
    expect(zeroOct?.heights.length).toBe(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
    expect(evalFistOfGodTileWasm(cylCtxA, 1, 0, 0, 12, Number.NaN, 4)).toBeNull();
    expect(evalFistOfGodTileWasm(cylCtxA, 1, 0, 0, 12, 120, 1)).toBeNull();

    // Independent buffers across consecutive calls
    const first = fistOfGodV1Generator.generateTile(cylCtxA, { level: 0, ts: 0, tu: 0 });
    const snapshotH = new Float32Array(first.heights);
    const snapshotM = new Uint8Array(first.material);
    fistOfGodV1Generator.generateTile(cylCtxA, { level: 0, ts: 40, tu: capTu });
    expect(first.heights).toEqual(snapshotH);
    expect(first.material).toEqual(snapshotM);
  });

  it('meets Rule-9 10x normalisedMs L0 tile budget via @arcward/perfkit measureBudget', async () => {
    const ctx = ringContext(
      ringSpecFromName('fist-perf-wasm', { ...presets.small, generator: 'fist-of-god-v1' }).spec,
    );
    const rimTu = Math.floor((ctx.halfWidthM * 0.85) / TILE_BASE_M);

    setFistOfGodWasmDisabledForTest(false);
    const wasmInterior = await measureBudget(
      () => fistOfGodV1Generator.generateTile(ctx, { level: 0, ts: 7, tu: 2 }),
      { rounds: 5, warmups: 2 },
    );
    const wasmRim = await measureBudget(
      () => fistOfGodV1Generator.generateTile(ctx, { level: 0, ts: 7, tu: rimTu }),
      { rounds: 5, warmups: 2 },
    );

    setFistOfGodWasmDisabledForTest(true);
    const tsInterior = await measureBudget(
      () => fistOfGodV1Generator.generateTile(ctx, { level: 0, ts: 7, tu: 2 }),
      { rounds: 3, warmups: 1 },
    );
    setFistOfGodWasmDisabledForTest(false);

    const infoSpeedup = tsInterior.ms / Math.max(1e-6, wasmInterior.ms);
    console.info(
      `[fist-of-god-wasm] L0 tile: interior=${wasmInterior.ms.toFixed(3)} ms (norm=${wasmInterior.normalisedMs.toFixed(3)} ms), rim=${wasmRim.ms.toFixed(3)} ms (norm=${wasmRim.normalisedMs.toFixed(3)} ms, factor=${wasmInterior.runnerFactor.toFixed(2)}) vs ts=${tsInterior.ms.toFixed(3)} ms (~${infoSpeedup.toFixed(1)}x info; real budget 2 ms, Rule-9 10x cap 20 ms)`,
    );

    // Rule-9 absolute normalisedMs cap only (real budget 2 ms -> 10x CI cap 20 ms; zero wall-clock ratio assertions).
    expect(wasmInterior.normalisedMs).toBeLessThan(20);
    expect(wasmRim.normalisedMs).toBeLessThan(20);
  });
});

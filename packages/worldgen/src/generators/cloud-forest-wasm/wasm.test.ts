// Differential bit-exact / <= 1e-12 parity, pure-TS fallback, wat2wasm --check guard,
// and @arcward/perfkit measureBudget tests for `cloud-forest-kernel.wasm`
// (`cloud-forest-v1`, Refs #736, #2219).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TILE_BASE_M, TILE_HEIGHT_SAMPLES, TILE_MATERIAL_SAMPLES } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type RingContext, ringContext } from '../../context/ring-context.ts';
import { cloudForestV1Generator } from '../cloud-forest-v1.ts';
import { resolveWat2Wasm } from './build.ts';
import { CLOUD_FOREST_KERNEL_WASM_B64 } from './bytes.ts';
import {
  CLOUD_FOREST_WASM_MAX_PAGES,
  decodeCloudForestWasmBase64,
  disposeCloudForestWasmInstance,
  evalCloudForestTileWasm,
  getCloudForestTileRuntime,
  getCloudForestWasmBytes,
  getCloudForestWasmModule,
  resetCloudForestWasmForTest,
  setCloudForestWasmDisabledForTest,
} from './runtime.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));

function stripWatComments(src: string): string {
  return src.replace(/;;.*$/gm, '');
}

function stripTsComments(src: string): string {
  return src.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
}

interface ParitySummary {
  minH: number;
  maxH: number;
  hasWater: boolean;
  hasRock: boolean;
  hasGrass: boolean;
}

function expectTileParity(ctx: RingContext, level: number, ts: number, tu: number): ParitySummary {
  setCloudForestWasmDisabledForTest(false);
  const wasmTile = cloudForestV1Generator.generateTile(ctx, { level, ts, tu });
  setCloudForestWasmDisabledForTest(true);
  const tsTile = cloudForestV1Generator.generateTile(ctx, { level, ts, tu });
  setCloudForestWasmDisabledForTest(false);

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
  let hasRock = false;
  let hasGrass = false;
  const ids = ctx.materialIds;
  for (let i = 0; i < wasmTile.material.length; i++) {
    const m = wasmTile.material[i];
    expect(m).toBe(tsTile.material[i]);
    if (m === ids.water) hasWater = true;
    if (m === ids.rock) hasRock = true;
    if (m === ids.grass) hasGrass = true;
  }

  return {
    minH: wasmTile.minH,
    maxH: wasmTile.maxH,
    hasWater,
    hasRock,
    hasGrass,
  };
}

describe('cloud-forest-kernel WAT/WASM module for cloud-forest-v1 (Refs #736, #2219)', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    setCloudForestWasmDisabledForTest(false);
    resetCloudForestWasmForTest();
  });

  it('is valid, <= 4,096 B, zero-import, static <= 2-page memory (0 memory.grow), fixed-width SIMD, LUT-decoded, Date.now-free, and passes --check', () => {
    const watSrc = readFileSync(join(wasmDir, 'cloud-forest-kernel.wat'), 'utf8');
    const strippedWat = stripWatComments(watSrc);
    expect(strippedWat).not.toContain('memory.grow');
    expect(strippedWat).toMatch(/\b(i32x4|f64x2|f32x4)\./);
    expect(strippedWat).not.toMatch(/\brelaxed_/);
    expect(watSrc).toContain('(memory (export "mem") 2 2)');

    const rtSrc = stripTsComments(readFileSync(join(wasmDir, 'runtime.ts'), 'utf8'));
    expect(rtSrc).not.toMatch(/\batob\b|\bBuffer\b|\bDate\.now\b/);

    const runtimeBytes = getCloudForestWasmBytes();
    const diskBytes = new Uint8Array(readFileSync(join(wasmDir, 'cloud-forest-kernel.wasm')));
    expect(runtimeBytes.byteLength).toBeGreaterThan(0);
    expect(runtimeBytes.byteLength).toBeLessThanOrEqual(4096);
    expect(runtimeBytes.includes(0xfd)).toBe(true);
    expect(Buffer.compare(runtimeBytes, diskBytes)).toBe(0);

    const decodedLut = decodeCloudForestWasmBase64(CLOUD_FOREST_KERNEL_WASM_B64);
    const decodedBuf = Buffer.from(CLOUD_FOREST_KERNEL_WASM_B64, 'base64');
    expect(Buffer.compare(decodedLut, decodedBuf)).toBe(0);
    expect(Buffer.compare(runtimeBytes, decodedBuf)).toBe(0);

    expect(WebAssembly.validate(runtimeBytes)).toBe(true);
    const mod = getCloudForestWasmModule();
    expect(mod).not.toBeNull();
    if (mod) {
      expect(WebAssembly.Module.imports(mod)).toEqual([]);
    }

    const ctx = ringContext(
      ringSpecFromName('cloud-forest-mem-check', {
        ...presets.small,
        generator: 'cloud-forest-v1',
      }).spec,
    );
    const rt = getCloudForestTileRuntime(ctx, 12);
    expect(rt).not.toBeNull();
    if (rt) {
      expect(rt.exports.mem.buffer.byteLength).toBe(CLOUD_FOREST_WASM_MAX_PAGES * 65_536);
      expect(() => rt.exports.mem.grow(1)).toThrow(RangeError);
    }

    if (resolveWat2Wasm() !== null) {
      execFileSync(process.execPath, [join(wasmDir, 'build.ts'), '--check'], { stdio: 'pipe' });
    }
  });

  it('falls back cleanly to pure TS when WebAssembly is unavailable', () => {
    const spec = ringSpecFromName('cloud-forest-fallback', {
      ...presets.small,
      generator: 'cloud-forest-v1',
    }).spec;
    const ctx = ringContext(spec);

    const wasmTile = cloudForestV1Generator.generateTile(ctx, { level: 0, ts: 2, tu: 1 });
    resetCloudForestWasmForTest();
    vi.stubGlobal('WebAssembly', undefined);
    expect(getCloudForestWasmModule()).toBeNull();
    const fallbackTile = cloudForestV1Generator.generateTile(ctx, { level: 0, ts: 2, tu: 1 });

    expect(fallbackTile.heights).toEqual(wasmTile.heights);
    expect(fallbackTile.material).toEqual(wasmTile.material);
    expect(fallbackTile.minH).toBe(wasmTile.minH);
    expect(fallbackTile.maxH).toBe(wasmTile.maxH);
  });

  it('matches pure-TS 0-ULP across open rings (tepui plateaus, rivers, plunge pools, rim foothills, presets.great)', () => {
    const bishopCtx = ringContext(
      ringSpecFromName('cloud-forest-bishop', {
        ringClass: 'bishop',
        generator: 'cloud-forest-v1',
      }).spec,
    );
    const smallCtx = ringContext(
      ringSpecFromName('cloud-forest-small', {
        ...presets.small,
        generator: 'cloud-forest-v1',
      }).spec,
    );
    const mediumCtx = ringContext(
      ringSpecFromName('cloud-forest-medium', {
        ...presets.medium,
        generator: 'cloud-forest-v1',
      }).spec,
    );
    const greatCtx = ringContext(
      ringSpecFromName('cloud-forest-great', {
        ...presets.great,
        generator: 'cloud-forest-v1',
      }).spec,
    );

    let riverTs = 0;
    let riverTu = 0;
    outer: for (let is = 0; is < 16; is++) {
      const sNorm = is / 16;
      for (let iu = -16; iu <= 16; iu++) {
        const uFrac = iu / 20;
        if (cloudForestV1Generator.sampleCoarse(bishopCtx, sNorm, uFrac).water) {
          riverTs = Math.floor((sNorm * bishopCtx.spec.circumferenceM) / TILE_BASE_M);
          riverTu = Math.round((uFrac * bishopCtx.halfWidthM) / TILE_BASE_M);
          break outer;
        }
      }
    }

    const rimTu = Math.floor((bishopCtx.halfWidthM * 0.85) / TILE_BASE_M);
    let anyWater = false;
    let anyRock = false;
    let anyGrass = false;
    for (const [level, ts, tu] of [
      [0, 0, 0],
      [0, bishopCtx.tilesAround0 - 1, 2],
      [0, 0, 2],
      [0, riverTs, riverTu],
      [0, 6, rimTu],
      [0, 6, -rimTu],
      [3, 2, 1],
      [8, 0, 0],
    ] as const) {
      const s = expectTileParity(bishopCtx, level, ts, tu);
      if (s.hasWater) anyWater = true;
      if (s.hasRock) anyRock = true;
      if (s.hasGrass) anyGrass = true;
    }
    expect(anyWater).toBe(true);
    expect(anyRock).toBe(true);
    expect(anyGrass).toBe(true);

    // Non-zero builderBandPhase + alt builderPeriodS
    const altCtx: RingContext = {
      ...bishopCtx,
      builderPeriodS: 9,
      builderBandPhase: 1.5,
      builderOctaves: { ...bishopCtx.builderOctaves, firstPeriodX: 9 },
    };
    expectTileParity(altCtx, 0, altCtx.tilesAround0 - 1, 2);
    expectTileParity(altCtx, 0, 0, 2);

    for (const ctx of [smallCtx, mediumCtx, greatCtx]) {
      const ctxRimTu = Math.floor((ctx.halfWidthM * 0.85) / TILE_BASE_M);
      expectTileParity(ctx, 0, 0, 0);
      expectTileParity(ctx, 0, ctx.tilesAround0 - 1, 1);
      expectTileParity(ctx, 0, 5, ctxRimTu);
      expectTileParity(ctx, 6, 1, -1);
    }
  });

  it('matches pure-TS 0-ULP across closed cylinders (incl. non-PoT L7 ts=2), guards, and buffer independence', () => {
    const cylPresetList = Object.values(cylinderPresets);
    const cylSpecA = ringSpecFromName('cloud-forest-cyl-a', {
      ...cylinderPresets.islandThree,
      generator: 'cloud-forest-v1',
    }).spec;
    const altCylPreset =
      cylPresetList.find((p) => p !== cylinderPresets.islandThree) ?? cylPresetList[0];
    const cylSpecB = ringSpecFromName('cloud-forest-cyl-b', {
      ...altCylPreset,
      generator: 'cloud-forest-v1',
    }).spec;

    const cylCtxA = ringContext(cylSpecA);
    expect(cylCtxA.tilesAround0).toBe(320);

    // Non-power-of-two L7 ts=0 and ts=2
    expectTileParity(cylCtxA, 7, 0, 0);
    expectTileParity(cylCtxA, 7, 2, 0);

    const capTu = Math.floor((cylCtxA.halfWidthM * 0.85) / TILE_BASE_M);
    for (const [level, ts, tu] of [
      [0, 0, 0],
      [0, cylCtxA.tilesAround0 - 1, 1],
      [0, 8, capTu],
      [0, 8, -capTu],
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
      cloudForestV1Generator.generateTile(cylCtxA, { level: 0, ts: Number.NaN, tu: 0 }),
    ).toThrow(RangeError);
    expect(() =>
      cloudForestV1Generator.generateTile(cylCtxA, {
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
      setCloudForestWasmDisabledForTest(false);
      const nanWasm = cloudForestV1Generator.generateTile(nanRadiusCtx, {
        level: 0,
        ts: 4,
        tu: testTu,
      });
      setCloudForestWasmDisabledForTest(true);
      const nanTs = cloudForestV1Generator.generateTile(nanRadiusCtx, {
        level: 0,
        ts: 4,
        tu: testTu,
      });
      setCloudForestWasmDisabledForTest(false);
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
    const zeroOct = evalCloudForestTileWasm(cylCtxA, 1, 0, 0, 0, 120, 24, 6);
    expect(zeroOct).not.toBeNull();
    expect(zeroOct?.heights.length).toBe(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
    expect(evalCloudForestTileWasm(cylCtxA, 1, 0, 0, 12, Number.NaN, 24, 6)).toBeNull();
    expect(evalCloudForestTileWasm(cylCtxA, 1, 0, 0, 12, 120, -1, 6)).toBeNull();

    // Independent buffers across consecutive calls
    const first = cloudForestV1Generator.generateTile(cylCtxA, { level: 0, ts: 0, tu: 0 });
    const snapshotH = new Float32Array(first.heights);
    const snapshotM = new Uint8Array(first.material);
    cloudForestV1Generator.generateTile(cylCtxA, { level: 0, ts: 40, tu: capTu });
    expect(first.heights).toEqual(snapshotH);
    expect(first.material).toEqual(snapshotM);
  });

  it('meets Rule-9 10x normalisedMs L0 tile budget via @arcward/perfkit measureBudget', async () => {
    const ctx = ringContext(
      ringSpecFromName('cloud-forest-perf-wasm', {
        ...presets.small,
        generator: 'cloud-forest-v1',
      }).spec,
    );

    setCloudForestWasmDisabledForTest(false);
    const wasmBudget = await measureBudget(
      () => cloudForestV1Generator.generateTile(ctx, { level: 0, ts: 6, tu: 2 }),
      { rounds: 5, warmups: 2 },
    );

    setCloudForestWasmDisabledForTest(true);
    const tsBudget = await measureBudget(
      () => cloudForestV1Generator.generateTile(ctx, { level: 0, ts: 6, tu: 2 }),
      { rounds: 3, warmups: 1 },
    );
    setCloudForestWasmDisabledForTest(false);

    const infoSpeedup = tsBudget.ms / Math.max(1e-6, wasmBudget.ms);
    console.info(
      `[cloud-forest-wasm] L0 tile: wasm=${wasmBudget.ms.toFixed(3)} ms (norm=${wasmBudget.normalisedMs.toFixed(3)} ms, factor=${wasmBudget.runnerFactor.toFixed(2)}) vs ts=${tsBudget.ms.toFixed(3)} ms (~${infoSpeedup.toFixed(1)}x info; real budget 2 ms, Rule-9 10x cap 20 ms)`,
    );

    // Rule-9 absolute normalisedMs cap only (real budget 2 ms -> 10x CI cap 20 ms; zero wall-clock ratio assertions).
    expect(wasmBudget.normalisedMs).toBeLessThan(20);
  });

  it('disposes cached WASM instance after 1,000 ms idle and re-instantiates with 0-ULP parity', () => {
    vi.useFakeTimers();
    const spec = ringSpecFromName('cloud-forest-idle-dispose', {
      ...presets.small,
      generator: 'cloud-forest-v1',
    }).spec;
    const ctx = ringContext(spec);
    const key = { level: 0, ts: 6, tu: 2 };

    setCloudForestWasmDisabledForTest(true);
    const tsTile = cloudForestV1Generator.generateTile(ctx, key);
    setCloudForestWasmDisabledForTest(false);

    const beforeIdle = cloudForestV1Generator.generateTile(ctx, key);
    expect(beforeIdle.heights).toEqual(tsTile.heights);
    expect(beforeIdle.material).toEqual(tsTile.material);

    const rt1 = getCloudForestTileRuntime(ctx, 12);
    expect(rt1).not.toBeNull();
    vi.advanceTimersByTime(999);
    expect(getCloudForestTileRuntime(ctx, 12)).toBe(rt1);

    vi.advanceTimersByTime(1);
    const rt2 = getCloudForestTileRuntime(ctx, 12);
    expect(rt2).not.toBeNull();
    expect(rt2).not.toBe(rt1);

    disposeCloudForestWasmInstance();
    const rt3 = getCloudForestTileRuntime(ctx, 12);
    expect(rt3).not.toBeNull();
    expect(rt3).not.toBe(rt2);

    const afterIdle = cloudForestV1Generator.generateTile(ctx, key);
    expect(afterIdle.heights).toEqual(tsTile.heights);
    expect(afterIdle.material).toEqual(tsTile.material);
    expect(afterIdle.minH).toBe(tsTile.minH);
    expect(afterIdle.maxH).toBe(tsTile.maxH);
  });
});

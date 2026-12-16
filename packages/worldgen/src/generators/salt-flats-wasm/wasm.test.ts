// Differential bit-exact / <= 1e-12 parity, pure-TS fallback, wat2wasm --check guard,
// and @arcward/perfkit measureBudget tests for `salt-flats-kernel.wasm`
// (`salt-flats-v1`, Refs #736, #2219).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TILE_BASE_M, TILE_HEIGHT_SAMPLES, TILE_MATERIAL_SAMPLES } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type RingContext, ringContext } from '../../context/ring-context.ts';
import { saltFlatsV1Generator } from '../salt-flats-v1.ts';
import { resolveWat2Wasm } from './build.ts';
import { SALT_FLATS_KERNEL_WASM_B64 } from './bytes.ts';
import {
  decodeSaltFlatsWasmBase64,
  disposeSaltFlatsWasmInstance,
  evalSaltFlatsTileWasm,
  getSaltFlatsTileRuntime,
  getSaltFlatsWasmBytes,
  getSaltFlatsWasmMemoryBytesForTest,
  getSaltFlatsWasmModule,
  resetSaltFlatsWasmForTest,
  SALT_FLATS_WASM_MAX_PAGES,
  setSaltFlatsWasmDisabledForTest,
} from './runtime.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));

function stripWatComments(src: string): string {
  return src.replace(/;;.*$/gm, '');
}

interface ParitySummary {
  minH: number;
  maxH: number;
  hasWater: boolean;
  hasRock: boolean;
  hasSnow: boolean;
}

function expectTileParity(ctx: RingContext, level: number, ts: number, tu: number): ParitySummary {
  setSaltFlatsWasmDisabledForTest(false);
  const wasmTile = saltFlatsV1Generator.generateTile(ctx, { level, ts, tu });
  setSaltFlatsWasmDisabledForTest(true);
  const tsTile = saltFlatsV1Generator.generateTile(ctx, { level, ts, tu });
  setSaltFlatsWasmDisabledForTest(false);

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
  let hasSnow = false;
  const ids = ctx.materialIds;
  for (let i = 0; i < wasmTile.material.length; i++) {
    const m = wasmTile.material[i];
    expect(m).toBe(tsTile.material[i]);
    if (m === ids.water) hasWater = true;
    if (m === ids.rock) hasRock = true;
    if (m === ids.snow) hasSnow = true;
  }

  return {
    minH: wasmTile.minH,
    maxH: wasmTile.maxH,
    hasWater,
    hasRock,
    hasSnow,
  };
}

describe('salt-flats-kernel WAT/WASM module for salt-flats-v1 (Refs #736, #2219)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    setSaltFlatsWasmDisabledForTest(false);
    resetSaltFlatsWasmForTest();
  });

  it('is valid, <= 4,096 B, zero-import, static <= 2-page memory (0 memory.grow), LUT-decoded, and passes --check', () => {
    const watSrc = readFileSync(join(wasmDir, 'salt-flats-kernel.wat'), 'utf8');
    expect(stripWatComments(watSrc)).not.toContain('memory.grow');

    const runtimeBytes = getSaltFlatsWasmBytes();
    const diskBytes = new Uint8Array(readFileSync(join(wasmDir, 'salt-flats-kernel.wasm')));
    expect(runtimeBytes.byteLength).toBeGreaterThan(0);
    expect(runtimeBytes.byteLength).toBeLessThanOrEqual(4096);
    expect(Buffer.compare(runtimeBytes, diskBytes)).toBe(0);

    const decodedLut = decodeSaltFlatsWasmBase64(SALT_FLATS_KERNEL_WASM_B64);
    const decodedBuf = Buffer.from(SALT_FLATS_KERNEL_WASM_B64, 'base64');
    expect(Buffer.compare(decodedLut, decodedBuf)).toBe(0);
    expect(Buffer.compare(runtimeBytes, decodedBuf)).toBe(0);

    expect(WebAssembly.validate(runtimeBytes)).toBe(true);
    const mod = getSaltFlatsWasmModule();
    expect(mod).not.toBeNull();
    if (mod) {
      expect(WebAssembly.Module.imports(mod)).toEqual([]);
    }

    const ctx = ringContext(
      ringSpecFromName('salt-flats-mem-check', {
        ...presets.small,
        generator: 'salt-flats-v1',
      }).spec,
    );
    const rt = getSaltFlatsTileRuntime(ctx, 12);
    expect(rt).not.toBeNull();
    if (rt) {
      expect(rt.exports.mem.buffer.byteLength).toBeLessThanOrEqual(
        SALT_FLATS_WASM_MAX_PAGES * 65_536,
      );
    }

    if (resolveWat2Wasm() !== null) {
      execFileSync(process.execPath, [join(wasmDir, 'build.ts'), '--check'], { stdio: 'pipe' });
    }
  });

  it('falls back cleanly to pure TS when WebAssembly is unavailable', () => {
    const spec = ringSpecFromName('salt-flats-fallback', {
      ...presets.small,
      generator: 'salt-flats-v1',
    }).spec;
    const ctx = ringContext(spec);

    const wasmTile = saltFlatsV1Generator.generateTile(ctx, { level: 0, ts: 2, tu: 0 });
    resetSaltFlatsWasmForTest();
    vi.stubGlobal('WebAssembly', undefined);
    expect(getSaltFlatsWasmModule()).toBeNull();
    const fallbackTile = saltFlatsV1Generator.generateTile(ctx, { level: 0, ts: 2, tu: 0 });

    expect(fallbackTile.heights).toEqual(wasmTile.heights);
    expect(fallbackTile.material).toEqual(wasmTile.material);
    expect(fallbackTile.minH).toBe(wasmTile.minH);
    expect(fallbackTile.maxH).toBe(wasmTile.maxH);
  });

  it('matches pure-TS 0-ULP across open rings (brine pans, salt crusts, cordillera, seams, presets.great)', () => {
    const bishopCtx = ringContext(
      ringSpecFromName('salt-flats-bishop', {
        ringClass: 'bishop',
        generator: 'salt-flats-v1',
      }).spec,
    );
    const smallCtx = ringContext(
      ringSpecFromName('salt-flats-small', {
        ...presets.small,
        generator: 'salt-flats-v1',
      }).spec,
    );
    const mediumCtx = ringContext(
      ringSpecFromName('salt-flats-medium', {
        ...presets.medium,
        generator: 'salt-flats-v1',
      }).spec,
    );
    const greatCtx = ringContext(
      ringSpecFromName('salt-flats-great', {
        ...presets.great,
        generator: 'salt-flats-v1',
      }).spec,
    );

    let brineTs = 0;
    let brineTu = 0;
    outer: for (let is = 0; is < 16; is++) {
      const sNorm = is / 16;
      for (let iu = -8; iu <= 8; iu++) {
        const uFrac = iu / 20;
        if (saltFlatsV1Generator.sampleCoarse(bishopCtx, sNorm, uFrac).water) {
          brineTs = Math.floor((sNorm * bishopCtx.spec.circumferenceM) / TILE_BASE_M);
          brineTu = Math.round((uFrac * bishopCtx.halfWidthM) / TILE_BASE_M);
          break outer;
        }
      }
    }

    const rimTu = Math.floor((bishopCtx.halfWidthM * 0.85) / TILE_BASE_M);
    let anyWater = false;
    let anyRock = false;
    let anySnow = false;
    for (const [level, ts, tu] of [
      [0, 0, 0],
      [0, bishopCtx.tilesAround0 - 1, 0],
      [0, brineTs, brineTu],
      [0, 6, rimTu],
      [0, 6, -rimTu],
      [3, 2, 0],
      [8, 0, 0],
    ] as const) {
      const s = expectTileParity(bishopCtx, level, ts, tu);
      if (s.hasWater) anyWater = true;
      if (s.hasRock) anyRock = true;
      if (s.hasSnow) anySnow = true;
    }
    expect(anyWater).toBe(true);
    expect(anyRock).toBe(true);
    expect(anySnow).toBe(true);

    // Non-zero builderBandPhase + alt builderPeriodS
    const altCtx: RingContext = {
      ...bishopCtx,
      builderPeriodS: 9,
      builderBandPhase: 1.5,
      builderOctaves: { ...bishopCtx.builderOctaves, firstPeriodX: 9 },
    };
    expectTileParity(altCtx, 0, altCtx.tilesAround0 - 1, 0);
    expectTileParity(altCtx, 0, 0, 0);

    for (const ctx of [smallCtx, mediumCtx, greatCtx]) {
      const ctxRimTu = Math.floor((ctx.halfWidthM * 0.85) / TILE_BASE_M);
      expectTileParity(ctx, 0, 0, 0);
      expectTileParity(ctx, 0, ctx.tilesAround0 - 1, 0);
      expectTileParity(ctx, 0, 5, ctxRimTu);
      expectTileParity(ctx, 6, 1, -1);
    }
  });

  it('matches pure-TS 0-ULP across closed cylinders (incl. non-PoT L7 ts=2), guards, and buffer independence', () => {
    const cylPresetList = Object.values(cylinderPresets);
    const cylSpecA = ringSpecFromName('salt-flats-cyl-a', {
      ...cylinderPresets.islandThree,
      generator: 'salt-flats-v1',
    }).spec;
    const altCylPreset =
      cylPresetList.find((p) => p !== cylinderPresets.islandThree) ?? cylPresetList[0];
    const cylSpecB = ringSpecFromName('salt-flats-cyl-b', {
      ...altCylPreset,
      generator: 'salt-flats-v1',
    }).spec;

    const cylCtxA = ringContext(cylSpecA);
    expect(cylCtxA.tilesAround0).toBe(320);

    // Non-power-of-two L7 ts=0 and ts=2
    expectTileParity(cylCtxA, 7, 0, 0);
    expectTileParity(cylCtxA, 7, 2, 0);

    const capTu = Math.floor((cylCtxA.halfWidthM * 0.85) / TILE_BASE_M);
    for (const [level, ts, tu] of [
      [0, 0, 0],
      [0, cylCtxA.tilesAround0 - 1, 0],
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
      saltFlatsV1Generator.generateTile(cylCtxA, { level: 0, ts: Number.NaN, tu: 0 }),
    ).toThrow(RangeError);
    expect(() =>
      saltFlatsV1Generator.generateTile(cylCtxA, {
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
      setSaltFlatsWasmDisabledForTest(false);
      const nanWasm = saltFlatsV1Generator.generateTile(nanRadiusCtx, {
        level: 0,
        ts: 4,
        tu: testTu,
      });
      setSaltFlatsWasmDisabledForTest(true);
      const nanTs = saltFlatsV1Generator.generateTile(nanRadiusCtx, {
        level: 0,
        ts: 4,
        tu: testTu,
      });
      setSaltFlatsWasmDisabledForTest(false);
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
    const zeroOct = evalSaltFlatsTileWasm(cylCtxA, 1, 0, 0, 0, 120, 24, 6);
    expect(zeroOct).not.toBeNull();
    expect(zeroOct?.heights.length).toBe(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
    expect(evalSaltFlatsTileWasm(cylCtxA, 1, 0, 0, 12, Number.NaN, 24, 6)).toBeNull();
    expect(evalSaltFlatsTileWasm(cylCtxA, 1, 0, 0, 12, 120, -1, 6)).toBeNull();

    // Independent buffers across consecutive calls
    const first = saltFlatsV1Generator.generateTile(cylCtxA, { level: 0, ts: 0, tu: 0 });
    const snapshotH = new Float32Array(first.heights);
    const snapshotM = new Uint8Array(first.material);
    saltFlatsV1Generator.generateTile(cylCtxA, { level: 0, ts: 40, tu: capTu });
    expect(first.heights).toEqual(snapshotH);
    expect(first.material).toEqual(snapshotM);
  });

  it('meets Rule-9 10x normalisedMs L0 tile budget via @arcward/perfkit measureBudget', async () => {
    const ctx = ringContext(
      ringSpecFromName('salt-flats-perf-wasm', {
        ...presets.small,
        generator: 'salt-flats-v1',
      }).spec,
    );

    setSaltFlatsWasmDisabledForTest(false);
    const wasmBudget = await measureBudget(
      () => saltFlatsV1Generator.generateTile(ctx, { level: 0, ts: 5, tu: 1 }),
      { rounds: 5, warmups: 2 },
    );

    setSaltFlatsWasmDisabledForTest(true);
    const tsBudget = await measureBudget(
      () => saltFlatsV1Generator.generateTile(ctx, { level: 0, ts: 5, tu: 1 }),
      { rounds: 3, warmups: 1 },
    );
    setSaltFlatsWasmDisabledForTest(false);

    const infoSpeedup = tsBudget.ms / Math.max(1e-6, wasmBudget.ms);
    console.info(
      `[salt-flats-wasm] L0 tile: wasm=${wasmBudget.ms.toFixed(3)} ms (norm=${wasmBudget.normalisedMs.toFixed(3)} ms, factor=${wasmBudget.runnerFactor.toFixed(2)}) vs ts=${tsBudget.ms.toFixed(3)} ms (~${infoSpeedup.toFixed(1)}x info; real budget 2 ms, Rule-9 10x cap 20 ms)`,
    );

    // Rule-9 absolute normalisedMs cap only (real budget 2 ms -> 10x CI cap 20 ms; zero wall-clock ratio assertions).
    expect(wasmBudget.normalisedMs).toBeLessThan(20);
  });

  it('meets L6 budget via measureBudget with zero ratio assertions', async () => {
    const ctx = ringContext(
      ringSpecFromName('salt-flats-l6-wasm', {
        ...presets.small,
        generator: 'salt-flats-v1',
      }).spec,
    );

    setSaltFlatsWasmDisabledForTest(false);
    const wasmBudget = await measureBudget(
      () => saltFlatsV1Generator.generateTile(ctx, { level: 6, ts: 0, tu: 0 }),
      { rounds: 5, warmups: 2 },
    );

    expect(wasmBudget.normalisedMs).toBeLessThan(20);
  });

  it('disposes cached WASM memory after 1s idle and re-instantiates cleanly with 0-ULP parity', async () => {
    resetSaltFlatsWasmForTest();
    expect(getSaltFlatsWasmMemoryBytesForTest()).toBe(0);

    const ctx = ringContext(
      ringSpecFromName('salt-flats-idle-wasm', {
        ...presets.small,
        generator: 'salt-flats-v1',
      }).spec,
    );
    const runtime = await getSaltFlatsTileRuntime(ctx, 8);
    expect(runtime).not.toBeNull();
    expect(getSaltFlatsWasmMemoryBytesForTest()).toBe(SALT_FLATS_WASM_MAX_PAGES * 65_536);

    const before = saltFlatsV1Generator.generateTile(ctx, { level: 0, ts: 5, tu: 1 });

    vi.useFakeTimers();
    try {
      saltFlatsV1Generator.generateTile(ctx, { level: 0, ts: 5, tu: 1 });
      vi.advanceTimersByTime(999);
      expect(getSaltFlatsWasmMemoryBytesForTest()).toBe(SALT_FLATS_WASM_MAX_PAGES * 65_536);

      vi.advanceTimersByTime(1);
      expect(getSaltFlatsWasmMemoryBytesForTest()).toBe(0);
    } finally {
      vi.useRealTimers();
    }

    const reinstantiated = await getSaltFlatsTileRuntime(ctx, 8);
    expect(reinstantiated).not.toBeNull();
    expect(getSaltFlatsWasmMemoryBytesForTest()).toBe(SALT_FLATS_WASM_MAX_PAGES * 65_536);

    const after = saltFlatsV1Generator.generateTile(ctx, { level: 0, ts: 5, tu: 1 });
    expect(after.heights).toEqual(before.heights);
    expect(after.material).toEqual(before.material);

    disposeSaltFlatsWasmInstance();
    expect(getSaltFlatsWasmMemoryBytesForTest()).toBe(0);
  });

  it('enforces static 2-page max memory bounds', async () => {
    const mod = await getSaltFlatsWasmModule();
    expect(mod).not.toBeNull();
    if (!mod) {
      throw new Error('Expected compiled salt-flats WASM module');
    }
    const inst = await WebAssembly.instantiate(mod);
    const mem = inst.exports.mem as WebAssembly.Memory;
    expect(mem.buffer.byteLength).toBe(SALT_FLATS_WASM_MAX_PAGES * 65_536);
    expect(() => mem.grow(1)).toThrow(RangeError);
  });
});

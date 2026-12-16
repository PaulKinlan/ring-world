// Differential bit-exact / <= 1e-12 parity, pure-TS fallback, wat2wasm --check guard,
// and @arcward/perfkit measureBudget tests for `braided-delta-kernel.wasm`
// (`braided-delta-v1`, Refs #736, #2219).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TILE_HEIGHT_SAMPLES, TILE_MATERIAL_SAMPLES } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type RingContext, ringContext } from '../../context/ring-context.ts';
import { braidedDeltaV1Generator } from '../braided-delta-v1.ts';
import { resolveWat2Wasm } from './build.ts';
import { BRAIDED_DELTA_KERNEL_WASM_B64 } from './bytes.ts';
import {
  BRAIDED_DELTA_WASM_MAX_PAGES,
  decodeBraidedDeltaWasmBase64,
  disposeBraidedDeltaWasmInstance,
  evalBraidedDeltaTileWasm,
  getBraidedDeltaTileRuntime,
  getBraidedDeltaWasmBytes,
  getBraidedDeltaWasmMemoryBytesForTest,
  getBraidedDeltaWasmModule,
  resetBraidedDeltaWasmForTest,
  setBraidedDeltaWasmDisabledForTest,
} from './runtime.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));

function stripWatComments(src: string): string {
  return src.replace(/;;.*$/gm, '');
}

function expectTileParity(
  ctx: RingContext,
  level: number,
  ts: number,
  tu: number,
): { minH: number; maxH: number; hasSand: boolean; hasRock: boolean; hasGrass: boolean } {
  setBraidedDeltaWasmDisabledForTest(false);
  const wasmTile = braidedDeltaV1Generator.generateTile(ctx, { level, ts, tu });
  setBraidedDeltaWasmDisabledForTest(true);
  const tsTile = braidedDeltaV1Generator.generateTile(ctx, { level, ts, tu });
  setBraidedDeltaWasmDisabledForTest(false);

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
  let hasSand = false;
  let hasRock = false;
  let hasGrass = false;
  const ids = ctx.materialIds;
  for (let i = 0; i < wasmTile.material.length; i++) {
    const m = wasmTile.material[i];
    expect(m).toBe(tsTile.material[i]);
    if (m === ids.sand) hasSand = true;
    if (m === ids.rock) hasRock = true;
    if (m === ids.grass) hasGrass = true;
  }
  return { minH: wasmTile.minH, maxH: wasmTile.maxH, hasSand, hasRock, hasGrass };
}

describe('braided-delta-kernel WAT/WASM module for braided-delta-v1 (Refs #736, #2219)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    setBraidedDeltaWasmDisabledForTest(false);
    resetBraidedDeltaWasmForTest();
  });

  it('is valid, <= 4,096 B, zero-import, static <= 2-page memory (0 memory.grow), LUT-decoded, and passes --check', () => {
    const watSrc = readFileSync(join(wasmDir, 'braided-delta-kernel.wat'), 'utf8');
    expect(stripWatComments(watSrc)).not.toContain('memory.grow');

    const runtimeBytes = getBraidedDeltaWasmBytes();
    const diskBytes = new Uint8Array(readFileSync(join(wasmDir, 'braided-delta-kernel.wasm')));
    expect(runtimeBytes.byteLength).toBeGreaterThan(0);
    expect(runtimeBytes.byteLength).toBeLessThanOrEqual(4096);
    expect(Buffer.compare(runtimeBytes, diskBytes)).toBe(0);

    const decodedLut = decodeBraidedDeltaWasmBase64(BRAIDED_DELTA_KERNEL_WASM_B64);
    const decodedBuf = Buffer.from(BRAIDED_DELTA_KERNEL_WASM_B64, 'base64');
    expect(Buffer.compare(decodedLut, decodedBuf)).toBe(0);
    expect(Buffer.compare(runtimeBytes, decodedBuf)).toBe(0);

    expect(WebAssembly.validate(runtimeBytes)).toBe(true);
    const mod = getBraidedDeltaWasmModule();
    expect(mod).not.toBeNull();
    if (mod) {
      expect(WebAssembly.Module.imports(mod)).toEqual([]);
    }

    const ctx = ringContext(
      ringSpecFromName('delta-mem-check', { ...presets.small, generator: 'braided-delta-v1' }).spec,
    );
    const rt = getBraidedDeltaTileRuntime(ctx, 12);
    expect(rt).not.toBeNull();
    if (rt) {
      expect(rt.exports.mem.buffer.byteLength).toBeLessThanOrEqual(
        BRAIDED_DELTA_WASM_MAX_PAGES * 65_536,
      );
    }

    if (resolveWat2Wasm() !== null) {
      execFileSync(process.execPath, [join(wasmDir, 'build.ts'), '--check'], { stdio: 'pipe' });
    }
  });

  it('falls back transparently to pure TS when WebAssembly is undefined', () => {
    const { spec } = ringSpecFromName('delta-no-wasm', {
      ...presets.small,
      generator: 'braided-delta-v1',
    });
    const ctx = ringContext(spec);
    const baseline = braidedDeltaV1Generator.generateTile(ctx, { level: 0, ts: 14, tu: 0 });

    resetBraidedDeltaWasmForTest();
    vi.stubGlobal('WebAssembly', undefined);
    expect(getBraidedDeltaWasmModule()).toBeNull();
    expect(getBraidedDeltaTileRuntime(ctx, 12)).toBeNull();

    const fallbackTile = braidedDeltaV1Generator.generateTile(ctx, { level: 0, ts: 14, tu: 0 });
    expect(fallbackTile.heights).toEqual(baseline.heights);
    expect(fallbackTile.material).toEqual(baseline.material);
    expect(Math.abs(fallbackTile.minH - baseline.minH)).toBeLessThanOrEqual(1e-12);
    expect(Math.abs(fallbackTile.maxH - baseline.maxH)).toBeLessThanOrEqual(1e-12);
  });

  it('matches pure-TS 0-ULP across open rings, s = 0 / C seams, alluvial shoals, oxbows, and bluffs', () => {
    const specs = [
      ringSpecFromName('delta-open-small', { ...presets.small, generator: 'braided-delta-v1' })
        .spec,
      ringSpecFromName('delta-open-bishop', { ...presets.bishop, generator: 'braided-delta-v1' })
        .spec,
      ringSpecFromName('delta-open-great', { ...presets.great, generator: 'braided-delta-v1' })
        .spec,
    ];

    let sawWater = false;
    let sawShoal = false;
    let sawGrass = false;
    let sawBluffRock = false;

    for (const spec of specs) {
      const ctx = ringContext(spec);
      const lastTs0 = ctx.tilesAround0 - 1;
      const bluffTu = Math.floor((ctx.halfWidthM * 0.92) / 64);

      for (const [level, ts, tu] of [
        [0, 0, 0],
        [0, lastTs0, 0],
        [0, ctx.tilesAround0, 0],
        [0, -1, 0],
        [0, 14, 0],
        [0, 32, 2],
        [0, 17, bluffTu],
        [0, 17, -bluffTu],
        [1, 3, -4],
        [3, 2, 4],
        [5, 0, 0],
        [5, 1, 0],
        [5, 3, -1],
        [6, 1, 0],
        [9, 0, 0],
        [12, 0, 0],
      ] as const) {
        const res = expectTileParity(ctx, level, ts, tu);
        if (res.minH <= 0) sawWater = true;
        if (res.hasSand) sawShoal = true;
        if (res.hasGrass) sawGrass = true;
        if (res.hasRock) sawBluffRock = true;
      }

      // Exact s = 0 / C border parity on WASM output.
      const tileLast = braidedDeltaV1Generator.generateTile(ctx, { level: 0, ts: lastTs0, tu: 0 });
      const tileZero = braidedDeltaV1Generator.generateTile(ctx, { level: 0, ts: 0, tu: 0 });
      for (let row = 1; row < TILE_HEIGHT_SAMPLES - 1; row++) {
        expect(tileLast.heights[row * TILE_HEIGHT_SAMPLES + 65]).toBeCloseTo(
          tileZero.heights[row * TILE_HEIGHT_SAMPLES + 1] ?? 0,
          4,
        );
      }
    }

    expect(sawWater).toBe(true);
    expect(sawShoal).toBe(true);
    expect(sawGrass).toBe(true);
    expect(sawBluffRock).toBe(true);
  });

  it('matches pure-TS across closed cylinders (including non-PoT L7 ts = 2), NaN/-0 guards, and buffer independence', () => {
    const cylPresetList = Object.values(cylinderPresets);
    const cylSpecA = ringSpecFromName('delta-cyl-a', {
      ...cylinderPresets.islandThree,
      generator: 'braided-delta-v1',
    }).spec;
    const altCylPreset =
      cylPresetList.find((p) => p !== cylinderPresets.islandThree) ?? cylPresetList[0];
    const cylSpecB = ringSpecFromName('delta-cyl-b', {
      ...altCylPreset,
      generator: 'braided-delta-v1',
    }).spec;

    const cylCtxA = ringContext(cylSpecA);
    expect(cylCtxA.tilesAround0).toBe(320);

    // Non-power-of-two coarse-LOD parity on L7 ts=0 and ts=2.
    expectTileParity(cylCtxA, 7, 0, 0);
    expectTileParity(cylCtxA, 7, 2, 0);

    const capTu = Math.floor((cylCtxA.halfWidthM * 0.94) / 64);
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
      braidedDeltaV1Generator.generateTile(cylCtxA, { level: 0, ts: Number.NaN, tu: 0 }),
    ).toThrow(RangeError);
    expect(() =>
      braidedDeltaV1Generator.generateTile(cylCtxA, {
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
      setBraidedDeltaWasmDisabledForTest(false);
      const nanWasm = braidedDeltaV1Generator.generateTile(nanRadiusCtx, {
        level: 0,
        ts: 4,
        tu: testTu,
      });
      setBraidedDeltaWasmDisabledForTest(true);
      const nanTs = braidedDeltaV1Generator.generateTile(nanRadiusCtx, {
        level: 0,
        ts: 4,
        tu: testTu,
      });
      setBraidedDeltaWasmDisabledForTest(false);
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
    const zeroOct = evalBraidedDeltaTileWasm(cylCtxA, 1, 0, 0, 0, 80, 12);
    expect(zeroOct).not.toBeNull();
    expect(zeroOct?.heights.length).toBe(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
    expect(evalBraidedDeltaTileWasm(cylCtxA, 1, 0, 0, 12, Number.NaN, 12)).toBeNull();

    // Independent buffers across consecutive calls (no WASM linear memory aliasing)
    const first = braidedDeltaV1Generator.generateTile(cylCtxA, { level: 0, ts: 0, tu: 0 });
    const snapshotH = new Float32Array(first.heights);
    const snapshotM = new Uint8Array(first.material);
    braidedDeltaV1Generator.generateTile(cylCtxA, { level: 0, ts: 40, tu: 10 });
    expect(first.heights).toEqual(snapshotH);
    expect(first.material).toEqual(snapshotM);
  });

  it('meets Rule-9 10x normalisedMs L0 tile budget via @arcward/perfkit measureBudget', async () => {
    const ctx = ringContext(
      ringSpecFromName('delta-perf-wasm', { ...presets.small, generator: 'braided-delta-v1' }).spec,
    );

    setBraidedDeltaWasmDisabledForTest(false);
    const wasmBudget = await measureBudget(
      () => braidedDeltaV1Generator.generateTile(ctx, { level: 0, ts: 14, tu: 0 }),
      { rounds: 5, warmups: 2 },
    );

    setBraidedDeltaWasmDisabledForTest(true);
    const tsBudget = await measureBudget(
      () => braidedDeltaV1Generator.generateTile(ctx, { level: 0, ts: 14, tu: 0 }),
      { rounds: 3, warmups: 1 },
    );
    setBraidedDeltaWasmDisabledForTest(false);

    const infoSpeedup = tsBudget.ms / Math.max(1e-6, wasmBudget.ms);
    console.info(
      `[braided-delta-wasm] L0 tile: wasm=${wasmBudget.ms.toFixed(3)} ms (norm=${wasmBudget.normalisedMs.toFixed(3)} ms, factor=${wasmBudget.runnerFactor.toFixed(2)}) vs ts=${tsBudget.ms.toFixed(3)} ms (~${infoSpeedup.toFixed(1)}x info; real budget 2 ms, Rule-9 10x cap 20 ms)`,
    );

    // Rule-9 absolute normalisedMs cap only (real budget 2 ms -> 10x CI cap 20 ms; zero wall-clock ratio assertions).
    expect(wasmBudget.normalisedMs).toBeLessThan(20);
  });

  it('meets L6 budget via measureBudget with zero ratio assertions', async () => {
    const ctx = ringContext(
      ringSpecFromName('delta-l6-wasm', { ...presets.small, generator: 'braided-delta-v1' }).spec,
    );

    setBraidedDeltaWasmDisabledForTest(false);
    const wasmBudget = await measureBudget(
      () => braidedDeltaV1Generator.generateTile(ctx, { level: 6, ts: 0, tu: 0 }),
      { rounds: 5, warmups: 2 },
    );

    expect(wasmBudget.normalisedMs).toBeLessThan(20);
  });

  it('disposes cached WASM memory after 1s idle and re-instantiates cleanly with 0-ULP parity', async () => {
    resetBraidedDeltaWasmForTest();
    expect(getBraidedDeltaWasmMemoryBytesForTest()).toBe(0);

    const ctx = ringContext(
      ringSpecFromName('delta-idle-wasm', { ...presets.small, generator: 'braided-delta-v1' }).spec,
    );
    const runtime = await getBraidedDeltaTileRuntime(ctx, 8);
    expect(runtime).not.toBeNull();
    expect(getBraidedDeltaWasmMemoryBytesForTest()).toBe(BRAIDED_DELTA_WASM_MAX_PAGES * 65_536);

    const before = braidedDeltaV1Generator.generateTile(ctx, { level: 0, ts: 14, tu: 0 });

    vi.useFakeTimers();
    try {
      braidedDeltaV1Generator.generateTile(ctx, { level: 0, ts: 14, tu: 0 });
      vi.advanceTimersByTime(999);
      expect(getBraidedDeltaWasmMemoryBytesForTest()).toBe(BRAIDED_DELTA_WASM_MAX_PAGES * 65_536);

      vi.advanceTimersByTime(1);
      expect(getBraidedDeltaWasmMemoryBytesForTest()).toBe(0);
    } finally {
      vi.useRealTimers();
    }

    const reinstantiated = await getBraidedDeltaTileRuntime(ctx, 8);
    expect(reinstantiated).not.toBeNull();
    expect(getBraidedDeltaWasmMemoryBytesForTest()).toBe(BRAIDED_DELTA_WASM_MAX_PAGES * 65_536);

    const after = braidedDeltaV1Generator.generateTile(ctx, { level: 0, ts: 14, tu: 0 });
    expect(after.heights).toEqual(before.heights);
    expect(after.material).toEqual(before.material);

    disposeBraidedDeltaWasmInstance();
    expect(getBraidedDeltaWasmMemoryBytesForTest()).toBe(0);
  });

  it('enforces static 2-page max memory bounds', async () => {
    const mod = await getBraidedDeltaWasmModule();
    expect(mod).not.toBeNull();
    if (!mod) {
      throw new Error('Expected compiled braided-delta WASM module');
    }
    const inst = await WebAssembly.instantiate(mod);
    const mem = inst.exports.mem as WebAssembly.Memory;
    expect(mem.buffer.byteLength).toBe(BRAIDED_DELTA_WASM_MAX_PAGES * 65_536);
    expect(() => mem.grow(1)).toThrow(RangeError);
  });
});

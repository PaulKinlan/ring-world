// Differential bit-exact / <= 1e-12 parity, pure-TS fallback, wat2wasm --check guard,
// and @arcward/perfkit measureBudget tests for `mesa-buttes-kernel.wasm`
// (`mesa-buttes-v1`, Paul Request #13, Refs #736, #2219).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TILE_HEIGHT_SAMPLES, TILE_MATERIAL_SAMPLES } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type RingContext, ringContext } from '../../context/ring-context.ts';
import { mesaButtesV1Generator } from '../mesa-buttes-v1.ts';
import { resolveWat2Wasm } from './build.ts';
import { MESA_BUTTES_KERNEL_WASM_B64 } from './bytes.ts';
import {
  decodeMesaButtesWasmBase64,
  evalMesaButtesTileWasm,
  getMesaButtesTileRuntime,
  getMesaButtesWasmBytes,
  getMesaButtesWasmModule,
  MESA_BUTTES_WASM_MAX_PAGES,
  resetMesaButtesWasmForTest,
  setMesaButtesWasmDisabledForTest,
} from './runtime.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));

function expectTileParity(
  ctx: RingContext,
  level: number,
  ts: number,
  tu: number,
): {
  minH: number;
  maxH: number;
  sawWater: boolean;
  sawGrass: boolean;
  sawRock: boolean;
  sawSand: boolean;
} {
  setMesaButtesWasmDisabledForTest(false);
  const wasmTile = mesaButtesV1Generator.generateTile(ctx, { level, ts, tu });
  setMesaButtesWasmDisabledForTest(true);
  const tsTile = mesaButtesV1Generator.generateTile(ctx, { level, ts, tu });
  setMesaButtesWasmDisabledForTest(false);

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
  let sawWater = false;
  let sawGrass = false;
  let sawRock = false;
  let sawSand = false;
  const ids = ctx.materialIds;
  for (let i = 0; i < wasmTile.material.length; i++) {
    const m = wasmTile.material[i];
    expect(m).toBe(tsTile.material[i]);
    if (m === ids.water) sawWater = true;
    else if (m === ids.grass) sawGrass = true;
    else if (m === ids.rock) sawRock = true;
    else if (m === ids.sand) sawSand = true;
  }
  return { minH: wasmTile.minH, maxH: wasmTile.maxH, sawWater, sawGrass, sawRock, sawSand };
}

describe('mesa-buttes-kernel WAT/WASM module for mesa-buttes-v1 (Refs #736, #2219)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    setMesaButtesWasmDisabledForTest(false);
    resetMesaButtesWasmForTest();
  });

  it('is valid, <= 4,096 B, zero-import, static <= 2-page memory, atob-free decoded, and passes --check when wat2wasm exists', () => {
    const runtimeBytes = getMesaButtesWasmBytes();
    const diskBytes = new Uint8Array(readFileSync(join(wasmDir, 'mesa-buttes-kernel.wasm')));
    expect(runtimeBytes.byteLength).toBeGreaterThan(0);
    expect(runtimeBytes.byteLength).toBeLessThanOrEqual(4096);
    expect(Buffer.compare(runtimeBytes, diskBytes)).toBe(0);

    const decodedLut = decodeMesaButtesWasmBase64(MESA_BUTTES_KERNEL_WASM_B64);
    const decodedBuf = Buffer.from(MESA_BUTTES_KERNEL_WASM_B64, 'base64');
    expect(Buffer.compare(decodedLut, decodedBuf)).toBe(0);
    expect(Buffer.compare(runtimeBytes, decodedBuf)).toBe(0);

    expect(WebAssembly.validate(runtimeBytes)).toBe(true);
    const mod = getMesaButtesWasmModule();
    expect(mod).not.toBeNull();
    if (mod) {
      expect(WebAssembly.Module.imports(mod)).toEqual([]);
    }

    const watText = readFileSync(join(wasmDir, 'mesa-buttes-kernel.wat'), 'utf8');
    expect(watText.replace(/;;[^\n]*/g, '')).not.toContain('memory.grow');

    const ctx = ringContext(
      ringSpecFromName('mesa-mem-check', { ...presets.small, generator: 'mesa-buttes-v1' }).spec,
    );
    const rt = getMesaButtesTileRuntime(ctx, 12, 64);
    expect(rt).not.toBeNull();
    if (rt) {
      expect(rt.exports.mem.buffer.byteLength).toBeLessThanOrEqual(
        MESA_BUTTES_WASM_MAX_PAGES * 65_536,
      );
    }

    if (resolveWat2Wasm() !== null) {
      execFileSync(process.execPath, [join(wasmDir, 'build.ts'), '--check'], { stdio: 'pipe' });
    }
  });

  it('falls back transparently to pure TS when WebAssembly is undefined', () => {
    const { spec } = ringSpecFromName('mesa-no-wasm', {
      ...presets.small,
      generator: 'mesa-buttes-v1',
    });
    const ctx = ringContext(spec);
    const baseline = mesaButtesV1Generator.generateTile(ctx, { level: 0, ts: 14, tu: 0 });

    resetMesaButtesWasmForTest();
    vi.stubGlobal('WebAssembly', undefined);
    expect(getMesaButtesWasmModule()).toBeNull();
    expect(getMesaButtesTileRuntime(ctx, 12, 64)).toBeNull();

    const fallbackTile = mesaButtesV1Generator.generateTile(ctx, { level: 0, ts: 14, tu: 0 });
    expect(fallbackTile.heights).toEqual(baseline.heights);
    expect(fallbackTile.material).toEqual(baseline.material);
    expect(Math.abs(fallbackTile.minH - baseline.minH)).toBeLessThanOrEqual(1e-12);
    expect(Math.abs(fallbackTile.maxH - baseline.maxH)).toBeLessThanOrEqual(1e-12);
  });

  it('matches pure-TS bit-for-bit across open rings, great-ring seams (s = 0 / C), arroyo oases, mesas, and all LOD levels', () => {
    const specs = [
      ringSpecFromName('redrock-canyon-alpha', { ...presets.small, generator: 'mesa-buttes-v1' })
        .spec,
      ringSpecFromName('mesa-bishop', { ...presets.bishop, generator: 'mesa-buttes-v1' }).spec,
      ringSpecFromName('mesa-great-seam', { ...presets.great, generator: 'mesa-buttes-v1' }).spec,
    ];

    let sawWater = false;
    let sawGrass = false;
    let sawRock = false;
    let sawSand = false;

    for (const spec of specs) {
      const ctx = ringContext(spec);
      const lastTs0 = ctx.tilesAround0 - 1;
      const rimTu = Math.floor((ctx.halfWidthM * 0.9) / 64);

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
        [5, 0, 0],
        [5, 2, 0],
        [5, 4, -1],
        [6, 1, 0],
        [9, 0, 0],
        [12, 0, 0],
      ] as const) {
        const res = expectTileParity(ctx, level, ts, tu);
        if (res.sawWater) sawWater = true;
        if (res.sawGrass) sawGrass = true;
        if (res.sawRock) sawRock = true;
        if (res.sawSand) sawSand = true;
      }

      // Exact s = 0 / C border parity on WASM output
      const tileLast = mesaButtesV1Generator.generateTile(ctx, { level: 0, ts: lastTs0, tu: 0 });
      const tileZero = mesaButtesV1Generator.generateTile(ctx, { level: 0, ts: 0, tu: 0 });
      for (let row = 1; row < TILE_HEIGHT_SAMPLES - 1; row++) {
        expect(tileLast.heights[row * TILE_HEIGHT_SAMPLES + 65]).toBeCloseTo(
          tileZero.heights[row * TILE_HEIGHT_SAMPLES + 1] ?? 0,
          4,
        );
      }
    }

    expect(sawWater).toBe(true);
    expect(sawGrass).toBe(true);
    expect(sawRock).toBe(true);
    expect(sawSand).toBe(true);
  });

  it('matches pure-TS across O’Neill cylinders, -0, NaN radiusM, zero octaves, RangeError, and buffer independence', () => {
    const islandSpec = ringSpecFromName('mesa-island3', {
      ...cylinderPresets.islandThree,
      generator: 'mesa-buttes-v1',
    }).spec;
    const bandedSpec = ringSpecFromName('mesa-banded-cyl', {
      ...cylinderPresets.islandThreeBanded,
      generator: 'mesa-buttes-v1',
    }).spec;

    const islandCtx = ringContext(islandSpec);
    const capTu = Math.floor((islandCtx.halfWidthM * 0.9) / 64);
    for (const [level, ts, tu] of [
      [0, 0, 0],
      [0, islandCtx.tilesAround0 - 1, 0],
      [0, 12, capTu],
      [0, 12, -capTu],
      [6, 0, 0],
      [7, 0, 0],
      [7, 2, 0],
    ] as const) {
      expectTileParity(islandCtx, level, ts, tu);
    }

    const bandedCtx = ringContext(bandedSpec);
    expectTileParity(bandedCtx, 0, 0, 0);
    expectTileParity(bandedCtx, 0, bandedCtx.tilesAround0 - 1, 0);
    expectTileParity(bandedCtx, 2, 4, -3);

    // -0 coordinate parity
    expectTileParity(islandCtx, 0, -0, -0);

    // Non-finite tile coordinates throw RangeError identically
    expect(() =>
      mesaButtesV1Generator.generateTile(islandCtx, { level: 0, ts: Number.NaN, tu: 0 }),
    ).toThrow(RangeError);
    expect(() =>
      mesaButtesV1Generator.generateTile(islandCtx, {
        level: 0,
        ts: 0,
        tu: Number.POSITIVE_INFINITY,
      }),
    ).toThrow(RangeError);

    // Non-finite ctx.spec.radiusM falls back safely and matches TS bit-for-bit
    const nanRadiusCtx: RingContext = {
      ...islandCtx,
      spec: { ...islandCtx.spec, radiusM: Number.NaN },
    };
    expectTileParity(nanRadiusCtx, 0, 4, 0);
    expectTileParity(nanRadiusCtx, 0, 4, capTu);

    // Zero-octave & runtime-guard fallback checks
    const zeroOct = evalMesaButtesTileWasm(islandCtx, 1, 0, 0, 0, 120, 20, 8, -4.0);
    expect(zeroOct).not.toBeNull();
    expect(zeroOct?.heights.length).toBe(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
    expect(evalMesaButtesTileWasm(islandCtx, 1, 0, 0, 12, Number.NaN, 20, 8, -4.0)).toBeNull();
    expect(evalMesaButtesTileWasm(islandCtx, 1, 0, 0, 12, 120, 0, 8, -4.0)).toBeNull();

    // Independent buffers across consecutive calls (no WASM linear memory aliasing)
    const first = mesaButtesV1Generator.generateTile(islandCtx, { level: 0, ts: 0, tu: 0 });
    const snapshotH = new Float32Array(first.heights);
    const snapshotM = new Uint8Array(first.material);
    mesaButtesV1Generator.generateTile(islandCtx, { level: 0, ts: 40, tu: 10 });
    expect(first.heights).toEqual(snapshotH);
    expect(first.material).toEqual(snapshotM);
  });

  it('meets Rule-9 10x normalisedMs L0 tile budget via @arcward/perfkit measureBudget', async () => {
    const ctx = ringContext(
      ringSpecFromName('mesa-perf-wasm', { ...presets.small, generator: 'mesa-buttes-v1' }).spec,
    );

    setMesaButtesWasmDisabledForTest(false);
    const wasmBudget = await measureBudget(
      () => mesaButtesV1Generator.generateTile(ctx, { level: 0, ts: 14, tu: 0 }),
      { rounds: 5, warmups: 2 },
    );

    setMesaButtesWasmDisabledForTest(true);
    const tsBudget = await measureBudget(
      () => mesaButtesV1Generator.generateTile(ctx, { level: 0, ts: 14, tu: 0 }),
      { rounds: 3, warmups: 1 },
    );
    setMesaButtesWasmDisabledForTest(false);

    const infoSpeedup = tsBudget.ms / Math.max(1e-6, wasmBudget.ms);
    console.info(
      `[mesa-buttes-wasm] L0 tile: wasm=${wasmBudget.ms.toFixed(3)} ms (norm=${wasmBudget.normalisedMs.toFixed(3)} ms, factor=${wasmBudget.runnerFactor.toFixed(2)}) vs ts=${tsBudget.ms.toFixed(3)} ms (~${infoSpeedup.toFixed(1)}x info; real budget 2 ms, Rule-9 10x cap 20 ms)`,
    );

    // Rule-9 absolute normalisedMs cap only (real budget 2 ms -> 10x CI cap 20 ms; zero wall-clock ratio assertions).
    expect(wasmBudget.normalisedMs).toBeLessThan(20);
  });
});

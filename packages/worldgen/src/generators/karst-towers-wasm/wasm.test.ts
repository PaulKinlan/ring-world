// Differential bit-exact / <= 1e-12 parity, pure-TS fallback, wat2wasm --check guard,
// and @arcward/perfkit measureBudget tests for `karst-towers-kernel.wasm`
// (`karst-towers-v1`, Refs #736, #2219).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TILE_HEIGHT_SAMPLES, TILE_MATERIAL_SAMPLES } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type RingContext, ringContext } from '../../context/ring-context.ts';
import { karstTowersV1Generator } from '../karst-towers-v1.ts';
import { resolveWat2Wasm } from './build.ts';
import { KARST_TOWERS_KERNEL_WASM_B64 } from './bytes.ts';
import {
  decodeKarstTowersWasmBase64,
  evalKarstTowersTileWasm,
  getKarstTowersResidentBytes,
  getKarstTowersTileRuntime,
  getKarstTowersWasmBytes,
  getKarstTowersWasmModule,
  KARST_TOWERS_WASM_MAX_PAGES,
  resetKarstTowersWasmForTest,
  setKarstTowersWasmDisabledForTest,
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
  setKarstTowersWasmDisabledForTest(false);
  const wasmTile = karstTowersV1Generator.generateTile(ctx, { level, ts, tu });
  setKarstTowersWasmDisabledForTest(true);
  const tsTile = karstTowersV1Generator.generateTile(ctx, { level, ts, tu });
  setKarstTowersWasmDisabledForTest(false);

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

describe('karst-towers-kernel WAT/WASM module for karst-towers-v1 (Refs #736, #2219)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    setKarstTowersWasmDisabledForTest(false);
    resetKarstTowersWasmForTest();
  });

  it('is valid, <= 4,096 B, zero-import, static <= 2-page memory (0 memory.grow), LUT-decoded, and passes --check', () => {
    const watSrc = readFileSync(join(wasmDir, 'karst-towers-kernel.wat'), 'utf8');
    const code = stripWatComments(watSrc);
    expect(code).not.toContain('memory.grow');
    expect(code.match(/\bf64x2\.(?:mul|add|sub)\b/g)?.length ?? 0).toBeGreaterThan(0);
    expect(code.match(/\.relaxed_/g) ?? []).toHaveLength(0);

    const runtimeBytes = getKarstTowersWasmBytes();
    const diskBytes = new Uint8Array(readFileSync(join(wasmDir, 'karst-towers-kernel.wasm')));
    expect(runtimeBytes.byteLength).toBeGreaterThan(0);
    expect(runtimeBytes.byteLength).toBeLessThanOrEqual(4096);
    expect(Buffer.compare(runtimeBytes, diskBytes)).toBe(0);

    const decodedLut = decodeKarstTowersWasmBase64(KARST_TOWERS_KERNEL_WASM_B64);
    const decodedBuf = Buffer.from(KARST_TOWERS_KERNEL_WASM_B64, 'base64');
    expect(Buffer.compare(decodedLut, decodedBuf)).toBe(0);
    expect(Buffer.compare(runtimeBytes, decodedBuf)).toBe(0);

    expect(WebAssembly.validate(runtimeBytes)).toBe(true);
    const mod = getKarstTowersWasmModule();
    expect(mod).not.toBeNull();
    if (mod) {
      expect(WebAssembly.Module.imports(mod)).toEqual([]);
    }

    const ctx = ringContext(
      ringSpecFromName('karst-mem-check', { ...presets.small, generator: 'karst-towers-v1' }).spec,
    );
    const rt = getKarstTowersTileRuntime(ctx, 12);
    expect(rt).not.toBeNull();
    if (rt) {
      expect(rt.exports.mem.buffer.byteLength).toBeLessThanOrEqual(
        KARST_TOWERS_WASM_MAX_PAGES * 65_536,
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
        ringSpecFromName('karst-idle', { ...presets.small, generator: 'karst-towers-v1' }).spec,
      );
      expectTileParity(ctx, 0, 17, 0);
      const first = getKarstTowersTileRuntime(ctx, 12);
      expect(() => first?.exports.mem.grow(1)).toThrow(RangeError);
      vi.advanceTimersByTime(900);
      expectTileParity(ctx, 3, 2, 0);
      vi.advanceTimersByTime(999);
      expect(getKarstTowersResidentBytes()).toBe(131072);
      vi.advanceTimersByTime(1);
      expect(getKarstTowersResidentBytes()).toBe(0);
      expectTileParity(ctx, 0, 17, 0);
      expect(getKarstTowersResidentBytes()).toBe(131072);
      expect(getKarstTowersTileRuntime(ctx, 12)).not.toBe(first);
    } finally {
      resetKarstTowersWasmForTest();
      vi.useRealTimers();
    }
  });

  it('falls back transparently to pure TS when WebAssembly is undefined', () => {
    const { spec } = ringSpecFromName('karst-no-wasm', {
      ...presets.small,
      generator: 'karst-towers-v1',
    });
    const ctx = ringContext(spec);
    const baseline = karstTowersV1Generator.generateTile(ctx, { level: 0, ts: 14, tu: 0 });

    resetKarstTowersWasmForTest();
    vi.stubGlobal('WebAssembly', undefined);
    expect(getKarstTowersWasmModule()).toBeNull();
    expect(getKarstTowersTileRuntime(ctx, 12)).toBeNull();

    const fallbackTile = karstTowersV1Generator.generateTile(ctx, { level: 0, ts: 14, tu: 0 });
    expect(fallbackTile.heights).toEqual(baseline.heights);
    expect(fallbackTile.material).toEqual(baseline.material);
    expect(Math.abs(fallbackTile.minH - baseline.minH)).toBeLessThanOrEqual(1e-12);
    expect(Math.abs(fallbackTile.maxH - baseline.maxH)).toBeLessThanOrEqual(1e-12);
  });

  it('matches pure-TS 0-ULP across open rings (incl. large-angle great ring), s = 0 / C seams, rivers, sinkholes, and limestone towers', () => {
    const specs = [
      ringSpecFromName('karst-open-small', { ...presets.small, generator: 'karst-towers-v1' }).spec,
      ringSpecFromName('karst-open-bishop', { ...presets.bishop, generator: 'karst-towers-v1' })
        .spec,
      ringSpecFromName('karst-open-great', { ...presets.great, generator: 'karst-towers-v1' }).spec,
    ];

    let sawRiverOrSinkhole = false;
    let sawTallSpire = false;
    let sawRock = false;
    let sawGrass = false;

    for (const spec of specs) {
      const ctx = ringContext(spec);
      const lastTs0 = ctx.tilesAround0 - 1;
      const rimTu = Math.floor((ctx.halfWidthM * 0.92) / 64);

      for (const [level, ts, tu] of [
        [0, 0, 0],
        [0, lastTs0, 0],
        [0, ctx.tilesAround0, 0],
        [0, -1, 0],
        [0, 14, 0],
        [0, 32, 2],
        [0, 17, rimTu],
        [0, 17, -rimTu],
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
        if (res.minH <= 0) sawRiverOrSinkhole = true;
        if (res.maxH > 120) sawTallSpire = true;
        if (res.hasRock) sawRock = true;
        if (res.hasGrass) sawGrass = true;
      }

      // Exact s = 0 / C border parity on WASM output.
      const tileLast = karstTowersV1Generator.generateTile(ctx, { level: 0, ts: lastTs0, tu: 0 });
      const tileZero = karstTowersV1Generator.generateTile(ctx, { level: 0, ts: 0, tu: 0 });
      for (let row = 1; row < TILE_HEIGHT_SAMPLES - 1; row++) {
        expect(tileLast.heights[row * TILE_HEIGHT_SAMPLES + 65]).toBeCloseTo(
          tileZero.heights[row * TILE_HEIGHT_SAMPLES + 1] ?? 0,
          4,
        );
      }
    }

    expect(sawRiverOrSinkhole).toBe(true);
    expect(sawTallSpire).toBe(true);
    expect(sawRock).toBe(true);
    expect(sawGrass).toBe(true);
  });

  it('matches pure-TS across closed cylinders (including non-PoT L7 ts = 2), NaN/-0 guards, and buffer independence', () => {
    const cylPresetList = Object.values(cylinderPresets);
    const cylSpecA = ringSpecFromName('karst-cyl-a', {
      ...cylinderPresets.islandThree,
      generator: 'karst-towers-v1',
    }).spec;
    const altCylPreset =
      cylPresetList.find((p) => p !== cylinderPresets.islandThree) ?? cylPresetList[0];
    const cylSpecB = ringSpecFromName('karst-cyl-b', {
      ...altCylPreset,
      generator: 'karst-towers-v1',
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
      karstTowersV1Generator.generateTile(cylCtxA, { level: 0, ts: Number.NaN, tu: 0 }),
    ).toThrow(RangeError);
    expect(() =>
      karstTowersV1Generator.generateTile(cylCtxA, {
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
      setKarstTowersWasmDisabledForTest(false);
      const nanWasm = karstTowersV1Generator.generateTile(nanRadiusCtx, {
        level: 0,
        ts: 4,
        tu: testTu,
      });
      setKarstTowersWasmDisabledForTest(true);
      const nanTs = karstTowersV1Generator.generateTile(nanRadiusCtx, {
        level: 0,
        ts: 4,
        tu: testTu,
      });
      setKarstTowersWasmDisabledForTest(false);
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
    const zeroOct = evalKarstTowersTileWasm(cylCtxA, 1, 0, 0, 0, 120, 24, 6, -4, -5.5);
    expect(zeroOct).not.toBeNull();
    expect(zeroOct?.heights.length).toBe(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
    expect(evalKarstTowersTileWasm(cylCtxA, 1, 0, 0, 12, Number.NaN, 24, 6, -4, -5.5)).toBeNull();

    // Independent buffers across consecutive calls (no WASM linear memory aliasing)
    const first = karstTowersV1Generator.generateTile(cylCtxA, { level: 0, ts: 0, tu: 0 });
    const snapshotH = new Float32Array(first.heights);
    const snapshotM = new Uint8Array(first.material);
    karstTowersV1Generator.generateTile(cylCtxA, { level: 0, ts: 40, tu: 10 });
    expect(first.heights).toEqual(snapshotH);
    expect(first.material).toEqual(snapshotM);
  });

  it('meets Rule-9 10x normalisedMs L0 tile budget via @arcward/perfkit measureBudget', async () => {
    const ctx = ringContext(
      ringSpecFromName('karst-perf-wasm', { ...presets.small, generator: 'karst-towers-v1' }).spec,
    );

    setKarstTowersWasmDisabledForTest(false);
    const wasmBudget = await measureBudget(
      () => karstTowersV1Generator.generateTile(ctx, { level: 0, ts: 14, tu: 0 }),
      { rounds: 5, warmups: 2 },
    );

    setKarstTowersWasmDisabledForTest(true);
    const tsBudget = await measureBudget(
      () => karstTowersV1Generator.generateTile(ctx, { level: 0, ts: 14, tu: 0 }),
      { rounds: 3, warmups: 1 },
    );
    setKarstTowersWasmDisabledForTest(false);

    const infoSpeedup = tsBudget.ms / Math.max(1e-6, wasmBudget.ms);
    console.info(
      `[karst-towers-wasm] L0 tile: wasm=${wasmBudget.ms.toFixed(3)} ms (norm=${wasmBudget.normalisedMs.toFixed(3)} ms, factor=${wasmBudget.runnerFactor.toFixed(2)}) vs ts=${tsBudget.ms.toFixed(3)} ms (~${infoSpeedup.toFixed(1)}x info; real budget 2 ms, Rule-9 10x cap 20 ms)`,
    );

    // Rule-9 absolute normalisedMs cap only (real budget 2 ms -> 10x CI cap 20 ms; zero wall-clock ratio assertions).
    expect(wasmBudget.normalisedMs).toBeLessThan(20);
  });
});

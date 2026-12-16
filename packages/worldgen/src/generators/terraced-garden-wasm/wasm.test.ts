// Differential 0-ULP parity, pure-TS fallback, wat2wasm --check guard,
// and @arcward/perfkit measureBudget tests for `terraced-garden-kernel.wasm`
// (`terraced-garden-v1`, Refs #736, #2219).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TILE_BASE_M, TILE_HEIGHT_SAMPLES, TILE_MATERIAL_SAMPLES } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type RingContext, ringContext } from '../../context/ring-context.ts';
import { terracedGardenV1Generator } from '../terraced-garden-v1.ts';
import { resolveWat2Wasm } from './build.ts';
import { TERRACED_GARDEN_KERNEL_WASM_B64 } from './bytes.ts';
import {
  decodeTerracedGardenWasmBase64,
  disposeTerracedGardenWasmInstance,
  evalTerracedGardenTileWasm,
  getTerracedGardenTileRuntime,
  getTerracedGardenWasmBytes,
  getTerracedGardenWasmModule,
  resetTerracedGardenWasmForTest,
  setTerracedGardenWasmDisabledForTest,
  TERRACED_GARDEN_WASM_MAX_BYTES,
  TERRACED_GARDEN_WASM_MAX_PAGES,
} from './runtime.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));

function stripWatComments(src: string): string {
  return src.replace(/;;.*$/gm, '');
}

function stripTsComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
}

function expectTileParity(
  ctx: RingContext,
  level: number,
  ts: number,
  tu: number,
): {
  minH: number;
  maxH: number;
  hasWater: boolean;
  hasSand: boolean;
  hasRock: boolean;
  hasSnow: boolean;
  hasGrass: boolean;
} {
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
  let hasSnow = false;
  let hasGrass = false;
  const ids = ctx.materialIds;
  for (let i = 0; i < wasmTile.material.length; i++) {
    const m = wasmTile.material[i];
    expect(m).toBe(tsTile.material[i]);
    if (m === ids.water) hasWater = true;
    if (m === ids.sand) hasSand = true;
    if (m === ids.rock) hasRock = true;
    if (m === ids.snow) hasSnow = true;
    if (m === ids.grass) hasGrass = true;
  }
  return {
    minH: wasmTile.minH,
    maxH: wasmTile.maxH,
    hasWater,
    hasSand,
    hasRock,
    hasSnow,
    hasGrass,
  };
}

describe('terraced-garden-kernel WAT/WASM module for terraced-garden-v1 (Refs #736, #2219)', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    setTerracedGardenWasmDisabledForTest(false);
    resetTerracedGardenWasmForTest();
  });

  it('is valid, <= 4,096 B, zero-import, static <= 2-page memory (0 memory.grow), atob/Buffer-free, and passes --check', () => {
    const watSrc = readFileSync(join(wasmDir, 'terraced-garden-kernel.wat'), 'utf8');
    expect(stripWatComments(watSrc)).not.toContain('memory.grow');
    expect(watSrc).toContain('(memory (export "mem") 2 2)');
    expect(watSrc).toMatch(/\b(i32x4|f64x2|f32x4)\./);
    expect(watSrc).not.toMatch(/\brelaxed_/);

    const rtSrc = stripTsComments(readFileSync(join(wasmDir, 'runtime.ts'), 'utf8'));
    expect(rtSrc).not.toMatch(/\batob\b|\bBuffer\b/);
    expect(rtSrc).not.toMatch(/Date\.now/);
    const genSrc = stripTsComments(readFileSync(join(wasmDir, '../terraced-garden-v1.ts'), 'utf8'));
    expect(genSrc).not.toMatch(/\batob\b|\bBuffer\b/);

    const bytes = getTerracedGardenWasmBytes();
    const diskBytes = new Uint8Array(readFileSync(join(wasmDir, 'terraced-garden-kernel.wasm')));
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(TERRACED_GARDEN_WASM_MAX_BYTES);
    expect(bytes.includes(0xfd)).toBe(true);
    expect(bytes).toEqual(diskBytes);
    expect(Buffer.from(bytes).toString('base64')).toBe(TERRACED_GARDEN_KERNEL_WASM_B64);
    expect(WebAssembly.validate(bytes)).toBe(true);

    const mod = getTerracedGardenWasmModule();
    expect(mod).not.toBeNull();
    expect(WebAssembly.Module.imports(mod as WebAssembly.Module)).toEqual([]);

    const { spec } = ringSpecFromName('garden-wasm-check', presets.small);
    const ctx = ringContext(spec);
    const rt = getTerracedGardenTileRuntime(ctx, 8);
    expect(rt).not.toBeNull();
    expect(rt?.exports.mem.buffer.byteLength).toBe(TERRACED_GARDEN_WASM_MAX_PAGES * 65_536);
    if (rt) {
      expect(() => rt.exports.mem.grow(1)).toThrow(RangeError);
    }

    expect(decodeTerracedGardenWasmBase64('!@#').byteLength).toBe(0);
    expect(decodeTerracedGardenWasmBase64('A').byteLength).toBe(0);

    if (resolveWat2Wasm() !== null) {
      execFileSync(
        process.execPath,
        ['--experimental-strip-types', join(wasmDir, 'build.ts'), '--check'],
        { stdio: 'pipe' },
      );
    }
  });

  it('matches pure-TS 0-ULP across open rings (small, bishop, great), s = 0 / C seams, terraces, risers, canals, and orchards', () => {
    let sawWater = false;
    let sawSand = false;
    let sawRock = false;
    let sawGrass = false;

    for (const presetName of ['small', 'bishop', 'great'] as const) {
      const override = presets[presetName];
      const { spec } = ringSpecFromName(`garden-parity-${presetName}`, {
        ...override,
        generator: 'terraced-garden-v1',
      });
      const ctx = ringContext(spec);
      const maxTu = Math.floor(ctx.halfWidthM / TILE_BASE_M);
      const tiles0 = ctx.tilesAround0;

      const probes: [number, number, number][] = [
        [0, 0, 0], // central grand canal
        [0, tiles0 - 1, 0], // s = 0 / C seam
        [0, Math.floor(tiles0 * 0.25), Math.floor(maxTu * 0.45)], // mid terrace + orchard band
        [0, Math.floor(tiles0 * 0.6), -Math.floor(maxTu * 0.92)], // high terrace / rim snow
        [2, 0, 0],
        [4, 1, 0],
        [6, 0, 0],
      ];

      if (presetName === 'small') {
        const ids = ctx.materialIds;
        for (let i = 0; i <= 40; i++) {
          const uNorm = 0.05 + (i / 40) * 0.04;
          const cSample = terracedGardenV1Generator.sampleCoarse(ctx, 0.1, uNorm);
          if (cSample.material === ids.sand) {
            probes.push([
              0,
              Math.floor(0.1 * tiles0),
              Math.floor((uNorm * ctx.halfWidthM) / TILE_BASE_M),
            ]);
            break;
          }
        }
      }

      for (const [level, ts, tu] of probes) {
        const res = expectTileParity(ctx, level, ts, tu);
        if (res.hasWater) sawWater = true;
        if (res.hasSand) sawSand = true;
        if (res.hasRock) sawRock = true;
        if (res.hasGrass) sawGrass = true;
      }
    }

    expect(sawWater).toBe(true);
    expect(sawSand).toBe(true);
    expect(sawRock).toBe(true);
    expect(sawGrass).toBe(true);
  });

  it('matches pure-TS across closed cylinders (incl. non-PoT L7 ts=2), guards, multi-ring isolation, and buffer independence', () => {
    const cylPreset = cylinderPresets.islandThree;
    const { spec: cylSpec } = ringSpecFromName('garden-parity-cyl', {
      ...cylPreset,
      generator: 'terraced-garden-v1',
    });
    expect(cylSpec.ends).toBe('caps');
    const cylCtx = ringContext(cylSpec);
    const maxTu = Math.floor(cylCtx.halfWidthM / TILE_BASE_M);
    expectTileParity(cylCtx, 0, 0, 0);
    expectTileParity(cylCtx, 0, cylCtx.tilesAround0 - 1, Math.floor(maxTu * 0.65));
    expectTileParity(cylCtx, 7, 2, 0);

    // Multi-ring isolation & buffer independence
    const { spec: specA } = ringSpecFromName('garden-iso-a', {
      ...presets.small,
      generator: 'terraced-garden-v1',
    });
    const { spec: specB } = ringSpecFromName('garden-iso-b', {
      ...presets.great,
      generator: 'terraced-garden-v1',
    });
    const ctxA = ringContext(specA);
    const ctxB = ringContext(specB);

    const tileA1 = terracedGardenV1Generator.generateTile(ctxA, { level: 0, ts: 4, tu: 1 });
    const snapA1 = tileA1.heights.slice();
    const matA1 = tileA1.material.slice();
    const tileB = terracedGardenV1Generator.generateTile(ctxB, { level: 0, ts: 7, tu: -2 });
    expect(tileB.heights).not.toBe(tileA1.heights);
    expect(tileA1.heights).toEqual(snapA1);
    expect(tileA1.material).toEqual(matA1);

    // Guards return null safely
    expect(evalTerracedGardenTileWasm(ctxA, Number.NaN, 0, 0, 8, 300, 8)).toBeNull();
    expect(evalTerracedGardenTileWasm(ctxA, 0, 0, 0, 8, 300, 8)).toBeNull();
    expect(evalTerracedGardenTileWasm(ctxA, 1, 0, 0, -1, 300, 8)).toBeNull();
    expect(evalTerracedGardenTileWasm(ctxA, 1, 0, 0, 17, 300, 8)).toBeNull();

    // Missing WebAssembly falls back cleanly to pure TS
    resetTerracedGardenWasmForTest();
    vi.stubGlobal('WebAssembly', undefined);
    expect(getTerracedGardenWasmModule()).toBeNull();
    const fallbackTile = terracedGardenV1Generator.generateTile(ctxA, { level: 0, ts: 4, tu: 1 });
    expect(fallbackTile.heights).toEqual(snapA1);
    expect(fallbackTile.material).toEqual(matA1);
  });

  it('disposes cached WASM runtime after idle timeout or explicit dispose and preserves 0-ULP parity on re-instantiation', () => {
    vi.useFakeTimers();
    const { spec } = ringSpecFromName('garden-idle-test', {
      ...presets.small,
      generator: 'terraced-garden-v1',
    });
    const ctx = ringContext(spec);
    const baseline = terracedGardenV1Generator.generateTile(ctx, { level: 0, ts: 2, tu: 0 });
    const rt1 = getTerracedGardenTileRuntime(ctx, 8);
    expect(rt1).not.toBeNull();

    vi.advanceTimersByTime(1000);
    const rt2 = getTerracedGardenTileRuntime(ctx, 8);
    expect(rt2).not.toBeNull();
    expect(rt2).not.toBe(rt1);
    const afterIdle = terracedGardenV1Generator.generateTile(ctx, { level: 0, ts: 2, tu: 0 });
    expect(afterIdle.heights).toEqual(baseline.heights);
    expect(afterIdle.material).toEqual(baseline.material);

    disposeTerracedGardenWasmInstance();
    const rt3 = getTerracedGardenTileRuntime(ctx, 8);
    expect(rt3).not.toBeNull();
    expect(rt3).not.toBe(rt2);
    const afterExplicit = terracedGardenV1Generator.generateTile(ctx, { level: 0, ts: 2, tu: 0 });
    expect(afterExplicit.heights).toEqual(baseline.heights);
    expect(afterExplicit.material).toEqual(baseline.material);
  });

  it('meets Rule-9 10x normalisedMs L0 tile budget via @arcward/perfkit measureBudget', async () => {
    const { spec } = ringSpecFromName('garden-perf-small', {
      ...presets.small,
      generator: 'terraced-garden-v1',
    });
    const ctx = ringContext(spec);
    const key = { level: 0, ts: 14, tu: 4 };

    setTerracedGardenWasmDisabledForTest(true);
    const tsM = await measureBudget(() => {
      terracedGardenV1Generator.generateTile(ctx, key);
    });
    setTerracedGardenWasmDisabledForTest(false);
    const wasmM = await measureBudget(() => {
      terracedGardenV1Generator.generateTile(ctx, key);
    });

    console.log(
      `[terraced-garden-wasm] L0 tile: wasm=${wasmM.ms.toFixed(3)} ms (norm=${wasmM.normalisedMs.toFixed(3)} ms, factor=${wasmM.runnerFactor.toFixed(2)}) vs ts=${tsM.ms.toFixed(3)} ms (~${(tsM.ms / Math.max(wasmM.ms, 1e-6)).toFixed(1)}x info; real budget 20 ms, Rule-9 10x cap 200 ms)`,
    );
    expect(wasmM.normalisedMs).toBeLessThan(200);
  });
});

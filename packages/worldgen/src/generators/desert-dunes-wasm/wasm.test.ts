// Differential 0-ULP parity, pure-TS fallback, wat2wasm --check guard,
// and @arcward/perfkit measureBudget tests for `desert-dunes-kernel.wasm`
// (`desert-dunes-v1`, Refs #736, #2219).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TILE_BASE_M, TILE_HEIGHT_SAMPLES, TILE_MATERIAL_SAMPLES } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type RingContext, ringContext } from '../../context/ring-context.ts';
import { desertDunesV1Generator } from '../desert-dunes-v1.ts';
import { resolveWat2Wasm } from './build.ts';
import { DESERT_DUNES_KERNEL_WASM_B64 } from './bytes.ts';
import {
  DESERT_DUNES_WASM_MAX_BYTES,
  DESERT_DUNES_WASM_MAX_PAGES,
  decodeDesertDunesWasmBase64,
  disposeDesertDunesWasmInstance,
  evalDesertDunesTileWasm,
  getDesertDunesTileRuntime,
  getDesertDunesWasmBytes,
  getDesertDunesWasmModule,
  resetDesertDunesWasmForTest,
  setDesertDunesWasmDisabledForTest,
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
  hasGrass: boolean;
  hasRock: boolean;
  hasSand: boolean;
} {
  setDesertDunesWasmDisabledForTest(false);
  const wasmTile = desertDunesV1Generator.generateTile(ctx, { level, ts, tu });
  setDesertDunesWasmDisabledForTest(true);
  const tsTile = desertDunesV1Generator.generateTile(ctx, { level, ts, tu });
  setDesertDunesWasmDisabledForTest(false);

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
  let hasGrass = false;
  let hasRock = false;
  let hasSand = false;
  const ids = ctx.materialIds;
  for (let i = 0; i < wasmTile.material.length; i++) {
    const m = wasmTile.material[i];
    expect(m).toBe(tsTile.material[i]);
    if (m === ids.water) hasWater = true;
    if (m === ids.grass) hasGrass = true;
    if (m === ids.rock) hasRock = true;
    if (m === ids.sand) hasSand = true;
  }
  return {
    minH: wasmTile.minH,
    maxH: wasmTile.maxH,
    hasWater,
    hasGrass,
    hasRock,
    hasSand,
  };
}

describe('desert-dunes-kernel WAT/WASM module for desert-dunes-v1 (Refs #736, #2219)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    setDesertDunesWasmDisabledForTest(false);
    resetDesertDunesWasmForTest();
  });

  it('is valid fixed-width SIMD, 0 Relaxed SIMD, <= 4,096 B, zero-import, static 2-page bounded, idle-disposable, and passes --check', () => {
    const watSrc = stripWatComments(readFileSync(join(wasmDir, 'desert-dunes-kernel.wat'), 'utf8'));
    expect(watSrc).not.toContain('memory.grow');
    expect(watSrc).toContain('(memory (export "mem") 2 2)');
    expect(watSrc).toMatch(/\b(?:i32x4|f64x2|f32x4)\./);
    expect(watSrc).not.toMatch(/\brelaxed_/);

    const rtSrc = stripTsComments(readFileSync(join(wasmDir, 'runtime.ts'), 'utf8'));
    expect(rtSrc).not.toMatch(/\batob\b|\bBuffer\b|\bDate\.now\b/);
    const genSrc = stripTsComments(readFileSync(join(wasmDir, '../desert-dunes-v1.ts'), 'utf8'));
    expect(genSrc).not.toMatch(/\batob\b|\bBuffer\b/);

    const bytes = getDesertDunesWasmBytes();
    const diskBytes = new Uint8Array(readFileSync(join(wasmDir, 'desert-dunes-kernel.wasm')));
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(DESERT_DUNES_WASM_MAX_BYTES);
    expect(bytes).toContain(0xfd);
    expect(bytes).toEqual(diskBytes);
    expect(Buffer.from(bytes).toString('base64')).toBe(DESERT_DUNES_KERNEL_WASM_B64);
    expect(WebAssembly.validate(bytes)).toBe(true);

    const mod = getDesertDunesWasmModule();
    expect(mod).not.toBeNull();
    expect(WebAssembly.Module.imports(mod as WebAssembly.Module)).toEqual([]);

    const { spec } = ringSpecFromName('dunes-wasm-check', presets.small);
    const ctx = ringContext(spec);
    const rt = getDesertDunesTileRuntime(ctx, 8);
    expect(rt).not.toBeNull();
    expect(rt?.exports.mem.buffer.byteLength).toBe(DESERT_DUNES_WASM_MAX_PAGES * 65_536);
    expect(() => rt?.exports.mem.grow(1)).toThrow(RangeError);

    vi.useFakeTimers();
    try {
      const first = desertDunesV1Generator.generateTile(ctx, { level: 0, ts: 2, tu: 0 });
      vi.advanceTimersByTime(1100);
      const afterIdle = desertDunesV1Generator.generateTile(ctx, { level: 0, ts: 2, tu: 0 });
      expect(afterIdle.heights).toEqual(first.heights);
      expect(afterIdle.material).toEqual(first.material);
      disposeDesertDunesWasmInstance();
      const afterExplicit = desertDunesV1Generator.generateTile(ctx, { level: 0, ts: 2, tu: 0 });
      expect(afterExplicit.heights).toEqual(first.heights);
    } finally {
      vi.useRealTimers();
    }

    expect(decodeDesertDunesWasmBase64('!@#').byteLength).toBe(0);
    expect(decodeDesertDunesWasmBase64('A').byteLength).toBe(0);

    if (resolveWat2Wasm() !== null) {
      execFileSync(
        process.execPath,
        ['--experimental-strip-types', join(wasmDir, 'build.ts'), '--check'],
        { stdio: 'pipe' },
      );
    }
  });

  it('matches pure-TS 0-ULP across open rings (small, bishop, great), s = 0 / C seams, ergs, yardangs, oases, and rim lifts', () => {
    let sawWater = false;
    let sawGrass = false;
    let sawRock = false;
    let sawSand = false;

    for (const presetName of ['small', 'bishop', 'great'] as const) {
      const override = presets[presetName];
      const { spec } = ringSpecFromName(`dunes-parity-${presetName}`, {
        ...override,
        generator: 'desert-dunes-v1',
      });
      const ctx = ringContext(spec);
      const maxTu = Math.floor(ctx.halfWidthM / TILE_BASE_M);
      const tiles0 = ctx.tilesAround0;

      const probes: [number, number, number][] = [
        [0, 0, 0],
        [0, tiles0 - 1, 0],
        [0, Math.floor(tiles0 * 0.25), Math.floor(maxTu * 0.35)],
        [0, Math.floor(tiles0 * 0.6), -Math.floor(maxTu * 0.92)], // edge lift
        [2, 0, 0],
        [4, 1, 0],
        [6, 0, 0],
      ];

      if (presetName === 'small') {
        const ids = ctx.materialIds;
        let foundWater = false;
        let foundGrass = false;
        let foundRock = false;
        for (let iu = -6; iu <= 6 && !(foundWater && foundGrass && foundRock); iu++) {
          const uNorm = iu / 7;
          for (let is = 0; is < 48 && !(foundWater && foundGrass && foundRock); is++) {
            const sNorm = is / 48;
            const cSample = desertDunesV1Generator.sampleCoarse(ctx, sNorm, uNorm);
            const ts = Math.floor(sNorm * tiles0);
            const tu = Math.floor((uNorm * ctx.halfWidthM) / TILE_BASE_M);
            if (!foundWater && cSample.material === ids.water) {
              foundWater = true;
              probes.push([0, ts, tu]);
            } else if (!foundGrass && cSample.material === ids.grass) {
              foundGrass = true;
              probes.push([0, ts, tu]);
            } else if (!foundRock && cSample.material === ids.rock) {
              foundRock = true;
              probes.push([0, ts, tu]);
            }
          }
        }
      }

      for (const [level, ts, tu] of probes) {
        const res = expectTileParity(ctx, level, ts, tu);
        if (res.hasWater) sawWater = true;
        if (res.hasGrass) sawGrass = true;
        if (res.hasRock) sawRock = true;
        if (res.hasSand) sawSand = true;
      }
    }

    expect(sawWater).toBe(true);
    expect(sawGrass).toBe(true);
    expect(sawRock).toBe(true);
    expect(sawSand).toBe(true);
  });

  it('matches pure-TS across closed cylinders (incl. non-PoT L7 ts=2), guards, multi-ring isolation, and buffer independence', () => {
    const cylPreset = cylinderPresets.islandThree;
    const { spec: cylSpec } = ringSpecFromName('dunes-parity-cyl', {
      ...cylPreset,
      generator: 'desert-dunes-v1',
    });
    expect(cylSpec.ends).toBe('caps');
    const cylCtx = ringContext(cylSpec);
    const maxTu = Math.floor(cylCtx.halfWidthM / TILE_BASE_M);
    expectTileParity(cylCtx, 0, 0, 0);
    expectTileParity(cylCtx, 0, cylCtx.tilesAround0 - 1, Math.floor(maxTu * 0.9));
    expectTileParity(cylCtx, 7, 2, 0);

    // Multi-ring isolation & buffer independence
    const { spec: specA } = ringSpecFromName('dunes-iso-a', {
      ...presets.small,
      generator: 'desert-dunes-v1',
    });
    const { spec: specB } = ringSpecFromName('dunes-iso-b', {
      ...presets.great,
      generator: 'desert-dunes-v1',
    });
    const ctxA = ringContext(specA);
    const ctxB = ringContext(specB);

    const tileA1 = desertDunesV1Generator.generateTile(ctxA, { level: 0, ts: 4, tu: 1 });
    const snapA1 = tileA1.heights.slice();
    const matA1 = tileA1.material.slice();
    const tileB = desertDunesV1Generator.generateTile(ctxB, { level: 0, ts: 7, tu: -2 });
    expect(tileB.heights).not.toBe(tileA1.heights);
    expect(tileA1.heights).toEqual(snapA1);
    expect(tileA1.material).toEqual(matA1);

    // Guards return null safely
    expect(evalDesertDunesTileWasm(ctxA, Number.NaN, 0, 0, 8, 260, 16)).toBeNull();
    expect(evalDesertDunesTileWasm(ctxA, 0, 0, 0, 8, 260, 16)).toBeNull();
    expect(evalDesertDunesTileWasm(ctxA, 1, 0, 0, -1, 260, 16)).toBeNull();
    expect(evalDesertDunesTileWasm(ctxA, 1, 0, 0, 17, 260, 16)).toBeNull();

    // Missing WebAssembly falls back cleanly to pure TS
    resetDesertDunesWasmForTest();
    vi.stubGlobal('WebAssembly', undefined);
    expect(getDesertDunesWasmModule()).toBeNull();
    const fallbackTile = desertDunesV1Generator.generateTile(ctxA, { level: 0, ts: 4, tu: 1 });
    expect(fallbackTile.heights).toEqual(snapA1);
    expect(fallbackTile.material).toEqual(matA1);
  });

  it('meets Rule-9 10x normalisedMs L0 tile budget via @arcward/perfkit measureBudget', async () => {
    const { spec } = ringSpecFromName('dunes-perf-small', {
      ...presets.small,
      generator: 'desert-dunes-v1',
    });
    const ctx = ringContext(spec);
    const key = { level: 0, ts: 14, tu: 0 };

    setDesertDunesWasmDisabledForTest(true);
    const tsM = await measureBudget(() => {
      desertDunesV1Generator.generateTile(ctx, key);
    });
    setDesertDunesWasmDisabledForTest(false);
    const wasmM = await measureBudget(() => {
      desertDunesV1Generator.generateTile(ctx, key);
    });

    console.log(
      `[desert-dunes-wasm] L0 tile: wasm=${wasmM.ms.toFixed(3)} ms (norm=${wasmM.normalisedMs.toFixed(3)} ms, factor=${wasmM.runnerFactor.toFixed(2)}) vs ts=${tsM.ms.toFixed(3)} ms (~${(tsM.ms / Math.max(wasmM.ms, 1e-6)).toFixed(1)}x info; real budget 20 ms, Rule-9 10x cap 200 ms)`,
    );
    expect(wasmM.normalisedMs).toBeLessThan(200);
  });
});

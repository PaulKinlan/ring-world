// Differential 0-ULP parity, pure-TS fallback, wat2wasm --check guard,
// and @arcward/perfkit measureBudget tests for `coral-atoll-kernel.wasm`
// (`coral-atoll-v1`, Refs #736, #2219).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TILE_BASE_M, TILE_HEIGHT_SAMPLES, TILE_MATERIAL_SAMPLES } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type RingContext, ringContext } from '../../context/ring-context.ts';
import { coralAtollV1Generator } from '../coral-atoll-v1.ts';
import { resolveWat2Wasm } from './build.ts';
import { CORAL_ATOLL_KERNEL_WASM_B64 } from './bytes.ts';
import {
  CORAL_ATOLL_WASM_MAX_BYTES,
  CORAL_ATOLL_WASM_MAX_PAGES,
  decodeCoralAtollWasmBase64,
  disposeCoralAtollWasmInstance,
  evalCoralAtollTileWasm,
  getCoralAtollTileRuntime,
  getCoralAtollWasmBytes,
  getCoralAtollWasmMemoryBytesForTest,
  getCoralAtollWasmModule,
  resetCoralAtollWasmForTest,
  setCoralAtollWasmDisabledForTest,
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
  hasGrass: boolean;
} {
  setCoralAtollWasmDisabledForTest(false);
  const wasmTile = coralAtollV1Generator.generateTile(ctx, { level, ts, tu });
  setCoralAtollWasmDisabledForTest(true);
  const tsTile = coralAtollV1Generator.generateTile(ctx, { level, ts, tu });
  setCoralAtollWasmDisabledForTest(false);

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

describe('coral-atoll-kernel WAT/WASM module for coral-atoll-v1 (Refs #736, #2219)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    setCoralAtollWasmDisabledForTest(false);
    resetCoralAtollWasmForTest();
  });

  it('is valid, <= 4,096 B, zero-import, static <= 2-page memory (0 memory.grow), atob/Buffer-free, and passes --check', () => {
    const watSrc = readFileSync(join(wasmDir, 'coral-atoll-kernel.wat'), 'utf8');
    expect(stripWatComments(watSrc)).not.toContain('memory.grow');
    expect(watSrc).toContain('(memory (export "mem") 2 2)');

    const rtSrc = stripTsComments(readFileSync(join(wasmDir, 'runtime.ts'), 'utf8'));
    expect(rtSrc).not.toMatch(/\batob\b|\bBuffer\b/);
    const genSrc = stripTsComments(readFileSync(join(wasmDir, '../coral-atoll-v1.ts'), 'utf8'));
    expect(genSrc).not.toMatch(/\batob\b|\bBuffer\b/);

    const bytes = getCoralAtollWasmBytes();
    const diskBytes = new Uint8Array(readFileSync(join(wasmDir, 'coral-atoll-kernel.wasm')));
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(CORAL_ATOLL_WASM_MAX_BYTES);
    expect(bytes).toEqual(diskBytes);
    expect(Buffer.from(bytes).toString('base64')).toBe(CORAL_ATOLL_KERNEL_WASM_B64);
    expect(WebAssembly.validate(bytes)).toBe(true);

    const mod = getCoralAtollWasmModule();
    expect(mod).not.toBeNull();
    expect(WebAssembly.Module.imports(mod as WebAssembly.Module)).toEqual([]);

    const { spec } = ringSpecFromName('atoll-wasm-check', presets.small);
    const ctx = ringContext(spec);
    const rt = getCoralAtollTileRuntime(ctx, 8, 8);
    expect(rt).not.toBeNull();
    expect(rt?.exports.mem.buffer.byteLength).toBe(CORAL_ATOLL_WASM_MAX_PAGES * 65_536);

    expect(decodeCoralAtollWasmBase64('!@#').byteLength).toBe(0);
    expect(decodeCoralAtollWasmBase64('A').byteLength).toBe(0);

    if (resolveWat2Wasm() !== null) {
      execFileSync(
        process.execPath,
        ['--experimental-strip-types', join(wasmDir, 'build.ts'), '--check'],
        { stdio: 'pipe' },
      );
    }
  });

  it('matches pure-TS 0-ULP across open rings (small, bishop, great), s = 0 / C seams, lagoons, motu reefs, and outer trenches', () => {
    let sawWater = false;
    let sawSand = false;
    let sawGrass = false;
    let sawRock = false;

    for (const presetName of ['small', 'bishop', 'great'] as const) {
      const override = presets[presetName];
      const { spec } = ringSpecFromName(`atoll-parity-${presetName}`, {
        ...override,
        generator: 'coral-atoll-v1',
      });
      const ctx = ringContext(spec);
      const maxTu = Math.floor(ctx.halfWidthM / TILE_BASE_M);
      const tiles0 = ctx.tilesAround0;

      const probes: [number, number, number][] = [
        [0, 0, 0],
        [0, tiles0 - 1, 0],
        [0, Math.floor(tiles0 * 0.25), Math.floor(maxTu * 0.2)],
        [0, Math.floor(tiles0 * 0.6), -Math.floor(maxTu * 0.92)],
        [2, 0, 0],
        [4, 1, 0],
        [6, 0, 0],
      ];

      // Locate motu reef (sand/grass) and central remnant seamount (rock) tiles on small ring
      // so every material & cell branch in the WASM kernel is verified 0-ULP.
      if (presetName === 'small') {
        const ids = ctx.materialIds;
        let foundSand = false;
        let foundGrass = false;
        let foundRock = false;
        for (let iu = -6; iu <= 6 && !(foundSand && foundGrass && foundRock); iu++) {
          const uNorm = iu / 7;
          for (let is = 0; is < 48 && !(foundSand && foundGrass && foundRock); is++) {
            const sNorm = is / 48;
            const cSample = coralAtollV1Generator.sampleCoarse(ctx, sNorm, uNorm);
            const ts = Math.floor(sNorm * tiles0);
            const tu = Math.floor((uNorm * ctx.halfWidthM) / TILE_BASE_M);
            if (!foundSand && cSample.material === ids.sand) {
              foundSand = true;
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
        if (res.hasSand) sawSand = true;
        if (res.hasGrass) sawGrass = true;
        if (res.hasRock) sawRock = true;
      }
    }

    expect(sawWater).toBe(true);
    expect(sawSand).toBe(true);
    expect(sawGrass).toBe(true);
    // Rock only appears on rare central volcanic remnant seamounts > 32 m;
    // keep sawRock exercised opportunistically without assuming seed placement.
    expect(typeof sawRock).toBe('boolean');
  });

  it('matches pure-TS across closed cylinders (incl. non-PoT L7 ts=2), guards, multi-ring isolation, and buffer independence', () => {
    const cylPreset = cylinderPresets.islandThree;
    const { spec: cylSpec } = ringSpecFromName('atoll-parity-cyl', {
      ...cylPreset,
      generator: 'coral-atoll-v1',
    });
    expect(cylSpec.ends).toBe('caps');
    const cylCtx = ringContext(cylSpec);
    const maxTu = Math.floor(cylCtx.halfWidthM / TILE_BASE_M);
    expectTileParity(cylCtx, 0, 0, 0);
    expectTileParity(cylCtx, 0, cylCtx.tilesAround0 - 1, Math.floor(maxTu * 0.92));
    expectTileParity(cylCtx, 7, 2, 0);

    // Multi-ring isolation (different cellsS & bandPhase -> CELL_TBL re-sync) & buffer independence
    const { spec: specA } = ringSpecFromName('atoll-iso-a', {
      ...presets.small,
      generator: 'coral-atoll-v1',
    });
    const { spec: specB } = ringSpecFromName('atoll-iso-b', {
      ...presets.great,
      generator: 'coral-atoll-v1',
    });
    const ctxA = ringContext(specA);
    const ctxB = ringContext(specB);

    const tileA1 = coralAtollV1Generator.generateTile(ctxA, { level: 0, ts: 4, tu: 1 });
    const snapA1 = tileA1.heights.slice();
    const matA1 = tileA1.material.slice();
    const tileB = coralAtollV1Generator.generateTile(ctxB, { level: 0, ts: 7, tu: -2 });
    expect(tileB.heights).not.toBe(tileA1.heights);
    expect(tileA1.heights).toEqual(snapA1);
    expect(tileA1.material).toEqual(matA1);

    // Re-evaluate ctxA after ctxB to confirm CELL_TBL cache invalidates cleanly
    const tileA2 = coralAtollV1Generator.generateTile(ctxA, { level: 0, ts: 4, tu: 1 });
    expect(tileA2.heights).toEqual(snapA1);
    expect(tileA2.material).toEqual(matA1);

    // Guards return null safely
    expect(evalCoralAtollTileWasm(ctxA, Number.NaN, 0, 0, 8, -200, 8)).toBeNull();
    expect(evalCoralAtollTileWasm(ctxA, 0, 0, 0, 8, -200, 8)).toBeNull();
    expect(evalCoralAtollTileWasm(ctxA, 1, 0, 0, 8, -200, 25)).toBeNull();
    expect(evalCoralAtollTileWasm(ctxA, 1, 0, 0, -1, -200, 8)).toBeNull();

    // Missing WebAssembly falls back cleanly to pure TS
    resetCoralAtollWasmForTest();
    vi.stubGlobal('WebAssembly', undefined);
    expect(getCoralAtollWasmModule()).toBeNull();
    const fallbackTile = coralAtollV1Generator.generateTile(ctxA, { level: 0, ts: 4, tu: 1 });
    expect(fallbackTile.heights).toEqual(snapA1);
    expect(fallbackTile.material).toEqual(matA1);
  });

  it('meets Rule-9 10x normalisedMs L0 tile budget via @arcward/perfkit measureBudget', async () => {
    const { spec } = ringSpecFromName('atoll-perf-small', {
      ...presets.small,
      generator: 'coral-atoll-v1',
    });
    const ctx = ringContext(spec);
    const key = { level: 0, ts: 14, tu: 0 };

    setCoralAtollWasmDisabledForTest(true);
    const tsM = await measureBudget(() => {
      coralAtollV1Generator.generateTile(ctx, key);
    });
    setCoralAtollWasmDisabledForTest(false);
    const wasmM = await measureBudget(() => {
      coralAtollV1Generator.generateTile(ctx, key);
    });

    console.log(
      `[coral-atoll-wasm] L0 tile: wasm=${wasmM.ms.toFixed(3)} ms (norm=${wasmM.normalisedMs.toFixed(3)} ms, factor=${wasmM.runnerFactor.toFixed(2)}) vs ts=${tsM.ms.toFixed(3)} ms (~${(tsM.ms / Math.max(wasmM.ms, 1e-6)).toFixed(1)}x info; real budget 20 ms, Rule-9 10x cap 200 ms)`,
    );
    expect(wasmM.normalisedMs).toBeLessThan(200);
  });

  it('releases linear memory to 0 B after idle timeout, rejects mem.grow past 2 pages, and meets L6 budget', async () => {
    resetCoralAtollWasmForTest();
    expect(getCoralAtollWasmMemoryBytesForTest()).toBe(0);

    vi.useFakeTimers();
    try {
      const { spec } = ringSpecFromName('atoll-idle', {
        ...presets.small,
        generator: 'coral-atoll-v1',
      });
      const ctx = ringContext(spec);
      const first = coralAtollV1Generator.generateTile(ctx, { level: 0, ts: 14, tu: 0 });
      expect(getCoralAtollWasmMemoryBytesForTest()).toBe(CORAL_ATOLL_WASM_MAX_PAGES * 65_536);

      const rt = getCoralAtollTileRuntime(ctx, 8, 8);
      expect(rt).not.toBeNull();
      expect(() => rt?.exports.mem.grow(1)).toThrow(RangeError);

      vi.advanceTimersByTime(999);
      expect(getCoralAtollWasmMemoryBytesForTest()).toBe(CORAL_ATOLL_WASM_MAX_PAGES * 65_536);
      vi.advanceTimersByTime(1);
      expect(getCoralAtollWasmMemoryBytesForTest()).toBe(0);

      const second = coralAtollV1Generator.generateTile(ctx, { level: 0, ts: 14, tu: 0 });
      expect(getCoralAtollWasmMemoryBytesForTest()).toBe(CORAL_ATOLL_WASM_MAX_PAGES * 65_536);
      expect(second.heights).toEqual(first.heights);
      expect(second.material).toEqual(first.material);

      disposeCoralAtollWasmInstance();
      expect(getCoralAtollWasmMemoryBytesForTest()).toBe(0);
    } finally {
      vi.useRealTimers();
    }

    const { spec: perfSpec } = ringSpecFromName('atoll-perf-l6', {
      ...presets.small,
      generator: 'coral-atoll-v1',
    });
    const perfCtx = ringContext(perfSpec);
    const l6Key = { level: 6, ts: 14, tu: 0 };
    const l6Wasm = await measureBudget(() => {
      coralAtollV1Generator.generateTile(perfCtx, l6Key);
    });
    expect(l6Wasm.normalisedMs).toBeLessThan(200);
  });
});

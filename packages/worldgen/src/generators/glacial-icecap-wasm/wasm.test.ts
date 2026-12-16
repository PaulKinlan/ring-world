// Differential 0-ULP parity, pure-TS fallback, wat2wasm --check guard,
// and @arcward/perfkit measureBudget tests for `glacial-icecap-kernel.wasm`
// (`glacial-icecap-v1`, Refs #736, #2219).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TILE_BASE_M, TILE_HEIGHT_SAMPLES, TILE_MATERIAL_SAMPLES } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type RingContext, ringContext } from '../../context/ring-context.ts';
import { glacialIcecapV1Generator } from '../glacial-icecap-v1.ts';
import { resolveWat2Wasm } from './build.ts';
import { GLACIAL_ICECAP_KERNEL_WASM_B64 } from './bytes.ts';
import {
  decodeGlacialIcecapWasmBase64,
  disposeGlacialIcecapWasm,
  evalGlacialIcecapTileWasm,
  GLACIAL_ICECAP_WASM_MAX_BYTES,
  GLACIAL_ICECAP_WASM_MAX_PAGES,
  getGlacialIcecapTileRuntime,
  getGlacialIcecapWasmBytes,
  getGlacialIcecapWasmMemoryBytesForTest,
  getGlacialIcecapWasmModule,
  resetGlacialIcecapWasmForTest,
  setGlacialIcecapWasmDisabledForTest,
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
  hasRock: boolean;
  hasSand: boolean;
  hasSnow: boolean;
} {
  setGlacialIcecapWasmDisabledForTest(false);
  const wasmTile = glacialIcecapV1Generator.generateTile(ctx, { level, ts, tu });
  setGlacialIcecapWasmDisabledForTest(true);
  const tsTile = glacialIcecapV1Generator.generateTile(ctx, { level, ts, tu });
  setGlacialIcecapWasmDisabledForTest(false);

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
  let hasSand = false;
  let hasSnow = false;
  const ids = ctx.materialIds;
  for (let i = 0; i < wasmTile.material.length; i++) {
    const m = wasmTile.material[i];
    expect(m).toBe(tsTile.material[i]);
    if (m === ids.water) hasWater = true;
    if (m === ids.rock) hasRock = true;
    if (m === ids.sand) hasSand = true;
    if (m === ids.snow) hasSnow = true;
  }
  return {
    minH: wasmTile.minH,
    maxH: wasmTile.maxH,
    hasWater,
    hasRock,
    hasSand,
    hasSnow,
  };
}

describe('glacial-icecap-kernel WAT/WASM module for glacial-icecap-v1 (Refs #736, #2219)', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    setGlacialIcecapWasmDisabledForTest(false);
    resetGlacialIcecapWasmForTest();
  });

  it('is valid, <= 4,096 B, fixed-width SIMD only, zero-import, static <= 2-page memory (0 memory.grow), atob/Buffer-free, and passes --check', () => {
    const watSrc = readFileSync(join(wasmDir, 'glacial-icecap-kernel.wat'), 'utf8');
    const cleanWat = stripWatComments(watSrc);
    expect(cleanWat).not.toContain('memory.grow');
    expect(cleanWat).not.toContain('relaxed');
    expect(cleanWat).toMatch(/\b(v128|i32x4|f64x2)\./);
    expect(watSrc).toContain('(memory (export "mem") 2 2)');

    const rtSrc = stripTsComments(readFileSync(join(wasmDir, 'runtime.ts'), 'utf8'));
    expect(rtSrc).not.toMatch(/\batob\b|\bBuffer\b|\bDate\.now\b/);
    const genSrc = stripTsComments(readFileSync(join(wasmDir, '../glacial-icecap-v1.ts'), 'utf8'));
    expect(genSrc).not.toMatch(/\batob\b|\bBuffer\b/);

    const bytes = getGlacialIcecapWasmBytes();
    const diskBytes = new Uint8Array(readFileSync(join(wasmDir, 'glacial-icecap-kernel.wasm')));
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(GLACIAL_ICECAP_WASM_MAX_BYTES);
    expect(bytes).toEqual(diskBytes);
    expect(Buffer.from(bytes).toString('base64')).toBe(GLACIAL_ICECAP_KERNEL_WASM_B64);
    expect(WebAssembly.validate(bytes)).toBe(true);

    const mod = getGlacialIcecapWasmModule();
    expect(mod).not.toBeNull();
    expect(WebAssembly.Module.imports(mod as WebAssembly.Module)).toEqual([]);

    const { spec } = ringSpecFromName('icecap-wasm-check', presets.small);
    const ctx = ringContext(spec);
    const rt = getGlacialIcecapTileRuntime(ctx, 8);
    expect(rt).not.toBeNull();
    expect(rt?.exports.mem.buffer.byteLength).toBe(GLACIAL_ICECAP_WASM_MAX_PAGES * 65_536);

    expect(decodeGlacialIcecapWasmBase64('!@#').byteLength).toBe(0);
    expect(decodeGlacialIcecapWasmBase64('A').byteLength).toBe(0);

    if (resolveWat2Wasm() !== null) {
      execFileSync(
        process.execPath,
        ['--experimental-strip-types', join(wasmDir, 'build.ts'), '--check'],
        { stdio: 'pipe' },
      );
    }
  });

  it('matches pure-TS 0-ULP across open rings (small, bishop, great), s = 0 / C seams, ice domes, nunataks, outlets, and bays', () => {
    let sawWater = false;
    let sawRock = false;
    let sawSnow = false;

    for (const presetName of ['small', 'bishop', 'great'] as const) {
      const override = presets[presetName];
      const { spec } = ringSpecFromName(`icecap-parity-${presetName}`, {
        ...override,
        generator: 'glacial-icecap-v1',
      });
      const ctx = ringContext(spec);
      const maxTu = Math.floor(ctx.halfWidthM / TILE_BASE_M);
      const tiles0 = ctx.tilesAround0;

      const probes: [number, number, number][] = [
        [0, 0, 0],
        [0, tiles0 - 1, 0],
        [0, Math.floor(tiles0 * 0.25), Math.floor(maxTu * 0.35)],
        [0, Math.floor(tiles0 * 0.6), -Math.floor(maxTu * 0.9)],
        [2, 0, 0],
        [4, 1, 0],
        [6, 0, 0],
      ];

      if (presetName === 'small') {
        const ids = ctx.materialIds;
        let foundRock = false;
        let foundWater = false;
        for (let iu = -6; iu <= 6 && !(foundRock && foundWater); iu++) {
          const uNorm = iu / 7;
          for (let is = 0; is < 36 && !(foundRock && foundWater); is++) {
            const sNorm = is / 36;
            const cSample = glacialIcecapV1Generator.sampleCoarse(ctx, sNorm, uNorm);
            const ts = Math.floor(sNorm * tiles0);
            const tu = Math.floor((uNorm * ctx.halfWidthM) / TILE_BASE_M);
            if (!foundRock && cSample.material === ids.rock) {
              foundRock = true;
              probes.push([0, ts, tu]);
            } else if (!foundWater && cSample.material === ids.water) {
              foundWater = true;
              probes.push([0, ts, tu]);
            }
          }
        }
      }

      for (const [level, ts, tu] of probes) {
        const res = expectTileParity(ctx, level, ts, tu);
        if (res.hasWater) sawWater = true;
        if (res.hasRock) sawRock = true;
        if (res.hasSnow) sawSnow = true;
      }
    }

    expect(sawWater).toBe(true);
    expect(sawRock).toBe(true);
    expect(sawSnow).toBe(true);
  });

  it('matches pure-TS across closed cylinders (incl. non-PoT L7 ts=2), guards, multi-ring isolation, and buffer independence', () => {
    const cylPreset = cylinderPresets.islandThree;
    const { spec: cylSpec } = ringSpecFromName('icecap-parity-cyl', {
      ...cylPreset,
      generator: 'glacial-icecap-v1',
    });
    expect(cylSpec.ends).toBe('caps');
    const cylCtx = ringContext(cylSpec);
    const maxTu = Math.floor(cylCtx.halfWidthM / TILE_BASE_M);
    expectTileParity(cylCtx, 0, 0, 0);
    expectTileParity(cylCtx, 0, cylCtx.tilesAround0 - 1, Math.floor(maxTu * 0.85));
    expectTileParity(cylCtx, 7, 2, 0);

    // Multi-ring isolation & buffer independence
    const { spec: specA } = ringSpecFromName('icecap-iso-a', {
      ...presets.small,
      generator: 'glacial-icecap-v1',
    });
    const { spec: specB } = ringSpecFromName('icecap-iso-b', {
      ...presets.great,
      generator: 'glacial-icecap-v1',
    });
    const ctxA = ringContext(specA);
    const ctxB = ringContext(specB);

    const tileA1 = glacialIcecapV1Generator.generateTile(ctxA, { level: 0, ts: 4, tu: 1 });
    const snapA1 = tileA1.heights.slice();
    const matA1 = tileA1.material.slice();
    const tileB = glacialIcecapV1Generator.generateTile(ctxB, { level: 0, ts: 7, tu: -2 });
    expect(tileB.heights).not.toBe(tileA1.heights);
    expect(tileA1.heights).toEqual(snapA1);
    expect(tileA1.material).toEqual(matA1);

    // Guards return null safely
    expect(evalGlacialIcecapTileWasm(ctxA, Number.NaN, 0, 0, 8, 600, 6, 16)).toBeNull();
    expect(evalGlacialIcecapTileWasm(ctxA, 0, 0, 0, 8, 600, 6, 16)).toBeNull();
    expect(evalGlacialIcecapTileWasm(ctxA, 1, 0, 0, 8, 600, 6, 0)).toBeNull();
    expect(evalGlacialIcecapTileWasm(ctxA, 1, 0, 0, -1, 600, 6, 16)).toBeNull();

    // Missing WebAssembly falls back cleanly to pure TS
    resetGlacialIcecapWasmForTest();
    vi.stubGlobal('WebAssembly', undefined);
    expect(getGlacialIcecapWasmModule()).toBeNull();
    const fallbackTile = glacialIcecapV1Generator.generateTile(ctxA, { level: 0, ts: 4, tu: 1 });
    expect(fallbackTile.heights).toEqual(snapA1);
    expect(fallbackTile.material).toEqual(matA1);
  });

  it('meets Rule-9 10x normalisedMs L0 tile budget via @arcward/perfkit measureBudget', async () => {
    const { spec } = ringSpecFromName('icecap-perf-small', {
      ...presets.small,
      generator: 'glacial-icecap-v1',
    });
    const ctx = ringContext(spec);
    const key = { level: 0, ts: 14, tu: 0 };

    setGlacialIcecapWasmDisabledForTest(true);
    const tsM = await measureBudget(() => {
      glacialIcecapV1Generator.generateTile(ctx, key);
    });
    setGlacialIcecapWasmDisabledForTest(false);
    const wasmM = await measureBudget(() => {
      glacialIcecapV1Generator.generateTile(ctx, key);
    });

    console.log(
      `[glacial-icecap-wasm] L0 tile: wasm=${wasmM.ms.toFixed(3)} ms (norm=${wasmM.normalisedMs.toFixed(3)} ms, factor=${wasmM.runnerFactor.toFixed(2)}) vs ts=${tsM.ms.toFixed(3)} ms (~${(tsM.ms / Math.max(wasmM.ms, 1e-6)).toFixed(1)}x info; real budget 20 ms, Rule-9 10x cap 200 ms)`,
    );
    expect(wasmM.normalisedMs).toBeLessThan(200);
  });

  it('releases linear memory to 0 B after idle timeout and preserves 0-ULP parity on re-instantiation', () => {
    resetGlacialIcecapWasmForTest();
    expect(getGlacialIcecapWasmMemoryBytesForTest()).toBe(0);

    vi.useFakeTimers();
    const { spec } = ringSpecFromName('icecap-idle', {
      ...presets.small,
      generator: 'glacial-icecap-v1',
    });
    const ctx = ringContext(spec);
    const first = glacialIcecapV1Generator.generateTile(ctx, { level: 0, ts: 5, tu: 0 });
    expect(getGlacialIcecapWasmMemoryBytesForTest()).toBe(GLACIAL_ICECAP_WASM_MAX_PAGES * 65_536);

    vi.advanceTimersByTime(999);
    expect(getGlacialIcecapWasmMemoryBytesForTest()).toBe(GLACIAL_ICECAP_WASM_MAX_PAGES * 65_536);
    vi.advanceTimersByTime(1);
    expect(getGlacialIcecapWasmMemoryBytesForTest()).toBe(0);

    const second = glacialIcecapV1Generator.generateTile(ctx, { level: 0, ts: 5, tu: 0 });
    expect(getGlacialIcecapWasmMemoryBytesForTest()).toBe(GLACIAL_ICECAP_WASM_MAX_PAGES * 65_536);
    expect(second.heights).toEqual(first.heights);
    expect(second.material).toEqual(first.material);

    disposeGlacialIcecapWasm();
    expect(getGlacialIcecapWasmMemoryBytesForTest()).toBe(0);
  });
});

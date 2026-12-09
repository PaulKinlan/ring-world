// Structural, 0-ULP parity, fallback, and Rule-9 budget verification for canopy-mist-kernel.wasm (#736).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { emptyViewState, type RingSpec, type ViewState } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { debugRing } from '../../debug/ring.ts';
import {
  CANOPY_MIST_INSTANCE_FLOATS,
  CANOPY_MIST_MAX_WISPS,
  type CanopyHeightSampler,
  CanopyMistCellCache,
  type PackCanopyMistOptions,
  type PackCanopyMistResult,
  packCanopyMistInto,
  packCanopyMistIntoTs,
} from '../placement.ts';
import { MAX_SYNC_WASM_BYTES, resolveWat2Wasm } from './build.ts';
import { CANOPY_MIST_KERNEL_WASM_B64, CANOPY_MIST_KERNEL_WASM_BYTES } from './bytes.ts';
import {
  decodeCanopyMistWasmB64,
  getCanopyMistWasmRuntime,
  resetCanopyMistWasmCacheForTests,
  setForceCanopyMistWasmFallback,
} from './index.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));
const buildScriptPath = join(wasmDir, 'build.ts');
const wasmFilePath = join(wasmDir, 'canopy-mist-kernel.wasm');
const watFilePath = join(wasmDir, 'canopy-mist-kernel.wat');
const indexFilePath = join(wasmDir, 'index.ts');

const forestValley: CanopyHeightSampler = () => 85.0;
const varyingForest: CanopyHeightSampler = (_r, absS, u) =>
  95 + 160 * Math.sin(absS * 0.009) * Math.cos(u * 0.011);

function assertBitExactParity(
  ring: RingSpec,
  view: Readonly<ViewState>,
  sampler: CanopyHeightSampler,
  opts: PackCanopyMistOptions = {},
): number {
  const outWasm = new Float32Array(CANOPY_MIST_MAX_WISPS * CANOPY_MIST_INSTANCE_FLOATS);
  const outTs = new Float32Array(CANOPY_MIST_MAX_WISPS * CANOPY_MIST_INSTANCE_FLOATS);
  const cWasm = new CanopyMistCellCache();
  const cTs = new CanopyMistCellCache();
  const rWasm: PackCanopyMistResult = { count: 0, cacheHit: false, probes: 0 };
  const rTs: PackCanopyMistResult = { count: 0, cacheHit: false, probes: 0 };

  const nWasm = packCanopyMistInto(ring, view, sampler, cWasm, outWasm, rWasm, opts);
  const nTs = packCanopyMistIntoTs(ring, view, sampler, cTs, outTs, rTs, opts);
  expect(nWasm).toBe(nTs);
  expect(rWasm).toEqual(rTs);

  const floatLen = nWasm * CANOPY_MIST_INSTANCE_FLOATS;
  const uWasm = new Uint32Array(outWasm.buffer, outWasm.byteOffset, floatLen);
  const uTs = new Uint32Array(outTs.buffer, outTs.byteOffset, floatLen);
  for (let i = 0; i < floatLen; i++) {
    expect(uWasm[i]).toBe(uTs[i]);
  }
  return nWasm;
}

afterEach(() => {
  setForceCanopyMistWasmFallback(false);
  resetCanopyMistWasmCacheForTests();
  vi.unstubAllGlobals();
});

describe('canopy-mist-kernel WAT/WASM module (#736)', () => {
  it('enforces <= 4,096 B, zero imports, 1-page static memory, atob-free B64_LUT, and build.ts --check', () => {
    const fileBytes = new Uint8Array(readFileSync(wasmFilePath));
    expect(fileBytes.byteLength).toBe(CANOPY_MIST_KERNEL_WASM_BYTES);
    expect(fileBytes.byteLength).toBeLessThanOrEqual(MAX_SYNC_WASM_BYTES);
    expect(WebAssembly.validate(fileBytes)).toBe(true);

    const decoded = decodeCanopyMistWasmB64(CANOPY_MIST_KERNEL_WASM_B64);
    expect(decoded.byteLength).toBe(fileBytes.byteLength);
    expect(Buffer.compare(Buffer.from(decoded), Buffer.from(fileBytes))).toBe(0);

    const mod = new WebAssembly.Module(fileBytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const exports = WebAssembly.Module.exports(mod).map((e) => e.name);
    expect(exports).toContain('mem');
    expect(exports).toContain('collectCanopyCells');
    expect(exports).toContain('buildCanopyCache');
    expect(exports).toContain('packCanopyFrame');

    const watSrc = readFileSync(watFilePath, 'utf8');
    const watNoComments = watSrc.replace(/;;.*$/gm, '');
    expect(watNoComments).toContain('(memory (export "mem") 1 1)');
    expect(watNoComments).not.toContain('memory.grow');

    const idxSrc = readFileSync(indexFilePath, 'utf8');
    const idxNoComments = idxSrc.replace(/\/\/.*$/gm, '');
    expect(idxNoComments).not.toMatch(/\batob\s*\(/);
    expect(idxNoComments).not.toContain('Buffer.');
    expect(idxNoComments).toContain('B64_LUT');

    if (resolveWat2Wasm() !== null) {
      execFileSync('node', [buildScriptPath, '--check'], { stdio: 'pipe' });
    }
  });

  it('matches packCanopyMistIntoTs bit-for-bit (0-ULP Uint32Array) across seam wraps, Option B O’Neill, varying terrain, and multi-cache alternation', () => {
    expect(getCanopyMistWasmRuntime()).not.toBeNull();

    const ring: RingSpec = { ...debugRing(), seed: 318707n };
    expect(
      assertBitExactParity(
        ring,
        { ...emptyViewState(), ts0: 0, s: ring.circumferenceM - 40, u: 0, h: 180 },
        forestValley,
      ),
    ).toBeGreaterThan(12);

    // Varying slopes/ocean/snowline mix + high spawnChance stopping at maxOut = 48.
    expect(
      assertBitExactParity(
        ring,
        { ...emptyViewState(), ts0: 12, s: 15, u: -150, h: 180 },
        varyingForest,
        { spawnChance: 0.9 },
      ),
    ).toBeGreaterThan(0);

    // Banded Option B O'Neill Cylinder (odd bands = 3).
    const oneillOptionB: RingSpec = {
      ...ring,
      seed: 318229n,
      ends: 'caps',
      bands: 3,
      radiusM: 3260,
      circumferenceM: 20_480,
      widthM: 8000,
    };
    expect(
      assertBitExactParity(
        oneillOptionB,
        { ...emptyViewState(), ts0: 0, s: 20480 / 12, u: 0, h: 180 },
        forestValley,
        { spawnChance: 0.9 },
      ),
    ).toBeGreaterThan(0);

    // Ocean / alpine snow / vacuum skip gates.
    expect(assertBitExactParity(ring, { ...emptyViewState(), h: 160 }, () => 8)).toBe(0);
    expect(
      assertBitExactParity(
        { ...ring, atmosphere: { ...ring.atmosphere, density: 0 } },
        { ...emptyViewState(), h: 160 },
        forestValley,
      ),
    ).toBe(0);

    // Multi-cache alternation preserves exact cached slots across cache hits.
    const cacheA = new CanopyMistCellCache();
    const cacheB = new CanopyMistCellCache();
    const outA = new Float32Array(CANOPY_MIST_MAX_WISPS * CANOPY_MIST_INSTANCE_FLOATS);
    const outB = new Float32Array(CANOPY_MIST_MAX_WISPS * CANOPY_MIST_INSTANCE_FLOATS);
    const res: PackCanopyMistResult = { count: 0, cacheHit: false, probes: 0 };
    const viewA = { ...emptyViewState(), ts0: 0, s: 100, u: 0, h: 180 };
    const viewB = { ...emptyViewState(), ts0: 20, s: 100, u: 500, h: 180 };

    const nA = packCanopyMistInto(ring, viewA, forestValley, cacheA, outA, res);
    packCanopyMistInto(ring, viewB, varyingForest, cacheB, outB, res);
    const snapA = new Uint32Array(outA.slice(0, nA * 12).buffer);

    const outA2 = new Float32Array(CANOPY_MIST_MAX_WISPS * CANOPY_MIST_INSTANCE_FLOATS);
    const nA2 = packCanopyMistInto(ring, viewA, forestValley, cacheA, outA2, res);
    expect(nA2).toBe(nA);
    expect(res.cacheHit).toBe(true);
    expect(res.probes).toBe(0);
    expect(new Uint32Array(outA2.slice(0, nA2 * 12).buffer)).toEqual(snapA);
  });

  it('falls back transparently when WebAssembly is unavailable', () => {
    const ring = { ...debugRing(), seed: 318707n };
    const view = { ...emptyViewState(), ts0: 0, s: 40, u: 0, h: 180 };
    const outNoWasm = new Float32Array(CANOPY_MIST_MAX_WISPS * CANOPY_MIST_INSTANCE_FLOATS);
    const outTs = new Float32Array(CANOPY_MIST_MAX_WISPS * CANOPY_MIST_INSTANCE_FLOATS);
    const cNoWasm = new CanopyMistCellCache();
    const cTs = new CanopyMistCellCache();
    const rNoWasm: PackCanopyMistResult = { count: 0, cacheHit: false, probes: 0 };
    const rTs: PackCanopyMistResult = { count: 0, cacheHit: false, probes: 0 };

    vi.stubGlobal('WebAssembly', undefined);
    resetCanopyMistWasmCacheForTests();
    expect(getCanopyMistWasmRuntime()).toBeNull();

    const nNoWasm = packCanopyMistInto(ring, view, forestValley, cNoWasm, outNoWasm, rNoWasm);
    const nTs = packCanopyMistIntoTs(ring, view, forestValley, cTs, outTs, rTs);

    expect(nNoWasm).toBe(nTs);
    expect(rNoWasm).toEqual(rTs);
    expect(nNoWasm).toBeGreaterThan(12);
    expect(Array.from(outNoWasm)).toEqual(Array.from(outTs));
  });

  it('meets Rule-9 10x CPU pack budget on both warm cache-hit and cold cache-rebuild paths', async () => {
    const ring = { ...debugRing(), seed: 318707n };
    const outWasm = new Float32Array(CANOPY_MIST_MAX_WISPS * CANOPY_MIST_INSTANCE_FLOATS);
    const outTs = new Float32Array(CANOPY_MIST_MAX_WISPS * CANOPY_MIST_INSTANCE_FLOATS);
    const cWasm = new CanopyMistCellCache();
    const cTs = new CanopyMistCellCache();
    const res: PackCanopyMistResult = { count: 0, cacheHit: false, probes: 0 };
    const view = { ...emptyViewState(), ts0: 0, s: 40, u: 0, h: 180 };

    packCanopyMistInto(ring, view, forestValley, cWasm, outWasm, res);
    const warmWasm = await measureBudget(
      () => packCanopyMistInto(ring, view, forestValley, cWasm, outWasm, res),
      { rounds: 20, warmups: 5, pauseMs: 2 },
    );

    setForceCanopyMistWasmFallback(true);
    packCanopyMistInto(ring, view, forestValley, cTs, outTs, res);
    const warmTs = await measureBudget(
      () => packCanopyMistInto(ring, view, forestValley, cTs, outTs, res),
      { rounds: 20, warmups: 5, pauseMs: 2 },
    );
    setForceCanopyMistWasmFallback(false);

    const coldWasm = await measureBudget(() => {
      cWasm.invalidate();
      packCanopyMistInto(ring, view, forestValley, cWasm, outWasm, res);
    });

    console.log(
      `[canopy-mist-wasm] warm=${warmWasm.ms.toFixed(4)} ms (norm=${warmWasm.normalisedMs.toFixed(4)} ms) vs ts=${warmTs.ms.toFixed(4)} ms; cold=${coldWasm.ms.toFixed(4)} ms (norm=${coldWasm.normalisedMs.toFixed(4)} ms, factor=${warmWasm.runnerFactor.toFixed(2)})`,
    );
    expect(warmWasm.normalisedMs).toBeLessThan(0.5);
    expect(coldWasm.normalisedMs).toBeLessThan(2.5);
  });
});

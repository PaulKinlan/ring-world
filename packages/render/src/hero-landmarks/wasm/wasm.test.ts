// Structural, 0-ULP parity, fallback, and Rule-9 budget verification for hero-landmarks-kernel.wasm (#736).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { debugRing } from '../../debug/ring.ts';
import {
  createHeroLandmarkPackScratch,
  type GroundHeightSampler,
  HERO_LANDMARK_DEFAULT_DRAW_DIST_M,
  HERO_LANDMARK_INSTANCE_FLOATS,
  packHeroLandmarksInto,
  packHeroLandmarksIntoTs,
} from '../placement.ts';
import { MAX_SYNC_WASM_BYTES, resolveWat2Wasm } from './build.ts';
import { HERO_LANDMARKS_KERNEL_WASM_B64, HERO_LANDMARKS_KERNEL_WASM_BYTES } from './bytes.ts';
import {
  decodeHeroLandmarksWasmB64,
  getHeroLandmarksWasmRuntime,
  HERO_LANDMARKS_WASM_MAX_VISIBLE,
  resetHeroLandmarksWasmCacheForTests,
  setForceHeroLandmarksWasmFallback,
} from './index.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));
const buildScriptPath = join(wasmDir, 'build.ts');
const wasmFilePath = join(wasmDir, 'hero-landmarks-kernel.wasm');
const watFilePath = join(wasmDir, 'hero-landmarks-kernel.wat');
const indexFilePath = join(wasmDir, 'index.ts');

function makeCylinderRing(): RingSpec {
  const circumferenceM = 20_480;
  return {
    ...debugRing(),
    name: 'island-three-wasm-test',
    seed: 0x4f4e45494c4cn,
    circumferenceM,
    radiusM: circumferenceM / (Math.PI * 2),
    widthM: 32_000,
    ends: 'caps',
  };
}

function makeGreatRing(): RingSpec {
  const base = debugRing();
  return {
    ...base,
    name: 'great-ring-wasm-test',
    seed: 0x123456789abcdef0n,
    circumferenceM: 262_144 * 4096,
  };
}

function assertBitExactParity(
  ring: RingSpec,
  cam: RingPos,
  camYaw: number,
  fovRad: number,
  drawDistanceM: number,
  groundSampler?: GroundHeightSampler,
): number {
  const sWasm = createHeroLandmarkPackScratch();
  const sTs = createHeroLandmarkPackScratch();
  const cWasm = packHeroLandmarksInto(
    ring,
    cam,
    camYaw,
    fovRad,
    drawDistanceM,
    sWasm,
    groundSampler,
  );
  const cTs = packHeroLandmarksIntoTs(ring, cam, camYaw, fovRad, drawDistanceM, sTs, groundSampler);

  expect(cWasm).toBe(cTs);
  expect(Array.from(sWasm.bucketCounts)).toEqual(Array.from(sTs.bucketCounts));
  expect(sWasm.buckets).toEqual(sTs.buckets);

  const floatLen = cWasm * HERO_LANDMARK_INSTANCE_FLOATS;
  const uWasm = new Uint32Array(sWasm.instances.buffer, sWasm.instances.byteOffset, floatLen);
  const uTs = new Uint32Array(sTs.instances.buffer, sTs.instances.byteOffset, floatLen);
  for (let i = 0; i < floatLen; i++) {
    expect(uWasm[i]).toBe(uTs[i]);
  }
  return cWasm;
}

afterEach(() => {
  setForceHeroLandmarksWasmFallback(false);
  resetHeroLandmarksWasmCacheForTests();
  vi.unstubAllGlobals();
});

describe('hero-landmarks-kernel WAT/WASM module (#736)', () => {
  it('enforces <= 4,096 B, zero imports, 1-page static memory, atob-free B64_LUT, and build.ts --check', () => {
    const fileBytes = new Uint8Array(readFileSync(wasmFilePath));
    expect(fileBytes.byteLength).toBe(HERO_LANDMARKS_KERNEL_WASM_BYTES);
    expect(fileBytes.byteLength).toBeLessThanOrEqual(MAX_SYNC_WASM_BYTES);
    expect(WebAssembly.validate(fileBytes)).toBe(true);

    const decoded = decodeHeroLandmarksWasmB64(HERO_LANDMARKS_KERNEL_WASM_B64);
    expect(decoded.byteLength).toBe(fileBytes.byteLength);
    expect(Buffer.compare(Buffer.from(decoded), Buffer.from(fileBytes))).toBe(0);

    const mod = new WebAssembly.Module(fileBytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const exports = WebAssembly.Module.exports(mod).map((e) => e.name);
    expect(exports).toContain('mem');
    expect(exports).toContain('collectHeroCandidates');
    expect(exports).toContain('packHeroCandidates');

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

  it('matches packHeroLandmarksIntoTs bit-for-bit (0-ULP Uint32Array) across seeds, rings, samplers, and edge cases', () => {
    expect(getHeroLandmarksWasmRuntime()).not.toBeNull();

    const ring = debugRing();
    const cyl = makeCylinderRing();
    const great = makeGreatRing();
    const tilesAround = Math.round(ring.circumferenceM / TILE_BASE_M);

    const cDefault = assertBitExactParity(
      ring,
      { ts0: 2, s: 15, u: 250, h: 55 },
      0.4,
      1.2,
      HERO_LANDMARK_DEFAULT_DRAW_DIST_M,
    );
    expect(cDefault).toBeGreaterThan(0);

    // Pre-wrap and wrapped s = 0 cameras.
    const cPreWrap = assertBitExactParity(
      ring,
      { ts0: 0, s: 120, u: 0, h: 60 },
      0.3,
      1.2,
      4_500,
      () => 42.0,
    );
    const cWrapped = assertBitExactParity(
      ring,
      { ts0: tilesAround, s: 120, u: 0, h: 60 },
      0.3,
      1.2,
      4_500,
      () => 42.0,
    );
    expect(cWrapped).toBe(cPreWrap);

    // Great Ring large ts0.
    const cGreat = assertBitExactParity(
      great,
      { ts0: 1_500_000_000, s: 33.25, u: -400, h: 90 },
      -1.1,
      1.4,
      6_000,
    );
    expect(cGreat).toBeGreaterThanOrEqual(0);

    // O'Neill cylinder (ends === 'caps', radius altitude clamp + even cellsAround dedup).
    const cCyl = assertBitExactParity(
      cyl,
      { ts0: 0, s: 50, u: 0, h: 35 },
      0,
      1.2,
      4_500,
      () => 30.0,
    );
    expect(cCyl).toBeGreaterThan(0);

    // Custom ridged/sloped/cliff terrain mix + underwater skip + invalid inputs.
    const ridgeSlopeSampler: GroundHeightSampler = (_r, ts0, s, u) => {
      const absS = ts0 * TILE_BASE_M + s;
      return 38 + 22 * Math.sin(absS * 0.013) * Math.cos(u * 0.011);
    };
    assertBitExactParity(
      ring,
      { ts0: 5, s: 41, u: -120, h: 72 },
      2.2,
      1.35,
      8_000,
      ridgeSlopeSampler,
    );
    expect(assertBitExactParity(ring, { ts0: 0, s: 0, u: 0, h: 50 }, 0, 1.2, 4_500, () => -5)).toBe(
      0,
    );
    expect(
      assertBitExactParity(
        { ...ring, circumferenceM: Number.NaN },
        { ts0: 0, s: 0, u: 0, h: 50 },
        0,
        1.2,
        4_500,
      ),
    ).toBe(0);
  });

  it('falls back transparently when WebAssembly is unavailable or maxVisible exceeds kernel cap', () => {
    const ring = debugRing();
    const cam: RingPos = { ts0: 2, s: 15, u: 250, h: 55 };

    // Missing WebAssembly (e.g. Cloudflare Workers CSP).
    vi.stubGlobal('WebAssembly', undefined);
    resetHeroLandmarksWasmCacheForTests();
    expect(getHeroLandmarksWasmRuntime()).toBeNull();
    const sNoWasm = createHeroLandmarkPackScratch();
    const sTs = createHeroLandmarkPackScratch();
    const cNoWasm = packHeroLandmarksInto(ring, cam, 0.4, 1.2, 4_500, sNoWasm, () => 45);
    const cTs = packHeroLandmarksIntoTs(ring, cam, 0.4, 1.2, 4_500, sTs, () => 45);
    expect(cNoWasm).toBe(cTs);
    expect(cNoWasm).toBeGreaterThan(0);
    expect(Array.from(sNoWasm.instances)).toEqual(Array.from(sTs.instances));

    // Oversized maxVisible (> HERO_LANDMARKS_WASM_MAX_VISIBLE) cleanly routes to TS.
    vi.unstubAllGlobals();
    resetHeroLandmarksWasmCacheForTests();
    expect(getHeroLandmarksWasmRuntime()).not.toBeNull();
    const bigScratch = createHeroLandmarkPackScratch(HERO_LANDMARKS_WASM_MAX_VISIBLE + 8);
    const bigTsScratch = createHeroLandmarkPackScratch(HERO_LANDMARKS_WASM_MAX_VISIBLE + 8);
    const cBig = packHeroLandmarksInto(ring, cam, 0.4, 1.2, 8_000, bigScratch, () => 45);
    const cBigTs = packHeroLandmarksIntoTs(ring, cam, 0.4, 1.2, 8_000, bigTsScratch, () => 45);
    expect(cBig).toBe(cBigTs);
    expect(cBig).toBeGreaterThan(0);
  });

  it('meets Rule-9 10x CPU pack budget via @arcward/perfkit measureBudget', async () => {
    const ring = debugRing();
    const scratchWasm = createHeroLandmarkPackScratch();
    const scratchTs = createHeroLandmarkPackScratch();
    const cam: RingPos = { ts0: 2, s: 15, u: 250, h: 55 };

    const wasmBench = await measureBudget(() => {
      packHeroLandmarksInto(ring, cam, 0.4, 1.2, HERO_LANDMARK_DEFAULT_DRAW_DIST_M, scratchWasm);
    });

    setForceHeroLandmarksWasmFallback(true);
    const tsBench = await measureBudget(() => {
      packHeroLandmarksInto(ring, cam, 0.4, 1.2, HERO_LANDMARK_DEFAULT_DRAW_DIST_M, scratchTs);
    });
    setForceHeroLandmarksWasmFallback(false);

    console.log(
      `[hero-landmarks-wasm] wasm=${wasmBench.ms.toFixed(4)} ms (norm=${wasmBench.normalisedMs.toFixed(4)} ms, factor=${wasmBench.runnerFactor.toFixed(2)}) vs ts=${tsBench.ms.toFixed(4)} ms`,
    );
    // Real target < 0.25 ms; Rule-9 10x CI threshold = 2.5 ms.
    expect(wasmBench.normalisedMs).toBeLessThan(2.5);
  });
});

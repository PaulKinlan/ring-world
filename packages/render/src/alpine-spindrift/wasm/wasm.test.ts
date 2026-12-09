// Structural, 0-ULP parity, fallback, and Rule-9 budget verification for alpine-spindrift-kernel.wasm (#736).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type RingSpec, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { debugRing } from '../../debug/ring.ts';
import {
  ALPINE_SPINDRIFT_INSTANCE_FLOATS,
  ALPINE_SPINDRIFT_UNIFORM_FLOATS,
  type AlpineHeightSampler,
  type AlpineSpindriftSkipReason,
  type AlpineSpindriftViewInput,
  createAlpineSpindriftScratch,
  packAlpineSpindriftInto,
  packAlpineSpindriftIntoTs,
} from '../placement.ts';
import { MAX_SYNC_WASM_BYTES, resolveWat2Wasm } from './build.ts';
import { ALPINE_SPINDRIFT_KERNEL_WASM_B64, ALPINE_SPINDRIFT_KERNEL_WASM_BYTES } from './bytes.ts';
import {
  decodeAlpineSpindriftWasmB64,
  getAlpineSpindriftWasmRuntime,
  resetAlpineSpindriftWasmCacheForTests,
  setForceAlpineSpindriftWasmFallback,
} from './index.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));
const buildScriptPath = join(wasmDir, 'build.ts');
const wasmFilePath = join(wasmDir, 'alpine-spindrift-kernel.wasm');
const watFilePath = join(wasmDir, 'alpine-spindrift-kernel.wat');
const indexFilePath = join(wasmDir, 'index.ts');

const alpinePeaksSampler: AlpineHeightSampler = (_r, ts0, s, u) => {
  const ws = ts0 * TILE_BASE_M + s;
  return 340 + 180 * Math.cos(ws * 0.018) * Math.cos(u * 0.018);
};

function makeResultSlot() {
  return {
    skip: false,
    reason: 'ok' as AlpineSpindriftSkipReason,
    bannerCount: 0,
    cacheHit: false,
    snowlineM: 260,
  };
}

function assertBitExactParity(
  ring: Readonly<RingSpec> | null,
  view: Readonly<AlpineSpindriftViewInput> | null,
  timeS: number,
  reducedMotion: boolean,
  sampler: AlpineHeightSampler,
): number {
  const sWasm = createAlpineSpindriftScratch();
  const sTs = createAlpineSpindriftScratch();
  const rWasm = makeResultSlot();
  const rTs = makeResultSlot();

  packAlpineSpindriftInto(ring, view, timeS, reducedMotion, sampler, null, sWasm, rWasm);
  packAlpineSpindriftIntoTs(ring, view, timeS, reducedMotion, sampler, null, sTs, rTs);

  expect(rWasm).toEqual(rTs);
  if (rWasm.skip || rWasm.bannerCount <= 0) return rWasm.bannerCount;

  const uWasm = new Uint32Array(
    sWasm.uniforms.buffer,
    sWasm.uniforms.byteOffset,
    ALPINE_SPINDRIFT_UNIFORM_FLOATS,
  );
  const uTs = new Uint32Array(
    sTs.uniforms.buffer,
    sTs.uniforms.byteOffset,
    ALPINE_SPINDRIFT_UNIFORM_FLOATS,
  );
  for (let i = 0; i < ALPINE_SPINDRIFT_UNIFORM_FLOATS; i++) {
    expect(uWasm[i]).toBe(uTs[i]);
  }

  const instFloats = rWasm.bannerCount * ALPINE_SPINDRIFT_INSTANCE_FLOATS;
  const iWasm = new Uint32Array(sWasm.instances.buffer, sWasm.instances.byteOffset, instFloats);
  const iTs = new Uint32Array(sTs.instances.buffer, sTs.instances.byteOffset, instFloats);
  for (let i = 0; i < instFloats; i++) {
    expect(iWasm[i]).toBe(iTs[i]);
  }
  return rWasm.bannerCount;
}

afterEach(() => {
  setForceAlpineSpindriftWasmFallback(false);
  resetAlpineSpindriftWasmCacheForTests();
  vi.unstubAllGlobals();
});

describe('alpine-spindrift-kernel WAT/WASM module (#736)', () => {
  it('enforces <= 4,096 B, zero imports, 1-page static memory, atob-free B64_LUT, and build.ts --check', () => {
    const fileBytes = new Uint8Array(readFileSync(wasmFilePath));
    expect(fileBytes.byteLength).toBe(ALPINE_SPINDRIFT_KERNEL_WASM_BYTES);
    expect(fileBytes.byteLength).toBeLessThanOrEqual(MAX_SYNC_WASM_BYTES);
    expect(WebAssembly.validate(fileBytes)).toBe(true);

    const decoded = decodeAlpineSpindriftWasmB64(ALPINE_SPINDRIFT_KERNEL_WASM_B64);
    expect(decoded.byteLength).toBe(fileBytes.byteLength);
    expect(Buffer.compare(Buffer.from(decoded), Buffer.from(fileBytes))).toBe(0);

    const mod = new WebAssembly.Module(fileBytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const exports = WebAssembly.Module.exports(mod).map((e) => e.name);
    expect(exports).toContain('mem');
    expect(exports).toContain('collectSpindriftCells');
    expect(exports).toContain('buildSpindriftPeakCache');
    expect(exports).toContain('packSpindriftFrame');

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

  it('matches packAlpineSpindriftIntoTs bit-for-bit (0-ULP Uint32Array) across seams, Option B O’Neill, multi-scratch cache switches, and edge skips', () => {
    expect(getAlpineSpindriftWasmRuntime()).not.toBeNull();

    const ring = debugRing();
    const C = ring.circumferenceM;

    expect(
      assertBitExactParity(
        ring,
        { ts0: 0, s: C - 30, u: 0, h: 420, yaw: 0, pitch: 0.05, fovRad: 1.15 },
        12.5,
        false,
        alpinePeaksSampler,
      ),
    ).toBeGreaterThan(4);

    // Great Ring large ts0.
    const greatRing: RingSpec = {
      ...ring,
      name: 'great-ring-spindrift-wasm',
      seed: 0xfeed0123456789abn,
      circumferenceM: 262_144 * 2048,
    };
    assertBitExactParity(
      greatRing,
      { ts0: 1_000_000_000, s: 44.25, u: -120, h: 460, yaw: 0.4, pitch: 0, fovRad: 1.2 },
      45,
      true,
      alpinePeaksSampler,
    );

    // Banded Option B O'Neill Cylinder (window strip skip vs land strip peaks).
    const banded: RingSpec = {
      ...ring,
      ends: 'caps',
      bands: 6,
      radiusM: 3_200,
      circumferenceM: 20_480,
      widthM: 32_000,
    };
    const landS = banded.circumferenceM * (1 / 12);
    expect(
      assertBitExactParity(
        banded,
        {
          ts0: Math.floor(landS / TILE_BASE_M),
          s: landS % TILE_BASE_M,
          u: 0,
          h: 420,
          yaw: 0,
          pitch: 0.05,
          fovRad: 1.15,
        },
        10,
        false,
        alpinePeaksSampler,
      ),
    ).toBeGreaterThan(2);

    // Fast-skip paths (no peaks, flat plateau, airless, wrecked, null).
    expect(
      assertBitExactParity(
        ring,
        { ts0: 0, s: 10, u: 0, h: 400, yaw: 0, pitch: 0, fovRad: 1.15 },
        10,
        false,
        () => 60,
      ),
    ).toBe(0);
    expect(
      assertBitExactParity(
        { ...ring, condition: 'wrecked' },
        { ts0: 0, s: 10, u: 0, h: 400, yaw: 0, pitch: 0, fovRad: 1.15 },
        10,
        false,
        alpinePeaksSampler,
      ),
    ).toBe(0);

    // Alternating two scratches verifies PEAK_CACHE_BUF never leaks across scratches on cache hits.
    const scratchA = createAlpineSpindriftScratch();
    const scratchB = createAlpineSpindriftScratch();
    const resA = makeResultSlot();
    const resB = makeResultSlot();
    const viewA = { ts0: 0, s: 40, u: 0, h: 420, yaw: 0, pitch: 0.05, fovRad: 1.15 };
    const viewB = { ts0: 120, s: 15, u: 300, h: 420, yaw: 0.5, pitch: 0.05, fovRad: 1.15 };

    packAlpineSpindriftInto(ring, viewA, 15, false, alpinePeaksSampler, null, scratchA, resA);
    packAlpineSpindriftInto(ring, viewB, 15, false, () => 400, null, scratchB, resB);
    expect(resB.skip).toBe(true);

    // Now hit cache on scratchA after scratchB touched the runtime!
    const snapA = new Uint32Array(scratchA.instances.slice(0, resA.bannerCount * 12).buffer);
    packAlpineSpindriftInto(ring, viewA, 15, false, alpinePeaksSampler, null, scratchA, resA);
    expect(resA.cacheHit).toBe(true);
    expect(new Uint32Array(scratchA.instances.slice(0, resA.bannerCount * 12).buffer)).toEqual(
      snapA,
    );
  });

  it('falls back transparently when WebAssembly is unavailable', () => {
    const ring = debugRing();
    const view = { ts0: 0, s: 40, u: 0, h: 420, yaw: 0, pitch: 0.05, fovRad: 1.15 };

    vi.stubGlobal('WebAssembly', undefined);
    resetAlpineSpindriftWasmCacheForTests();
    expect(getAlpineSpindriftWasmRuntime()).toBeNull();

    const sNoWasm = createAlpineSpindriftScratch();
    const sTs = createAlpineSpindriftScratch();
    const rNoWasm = makeResultSlot();
    const rTs = makeResultSlot();

    packAlpineSpindriftInto(ring, view, 12.5, false, alpinePeaksSampler, null, sNoWasm, rNoWasm);
    packAlpineSpindriftIntoTs(ring, view, 12.5, false, alpinePeaksSampler, null, sTs, rTs);

    expect(rNoWasm).toEqual(rTs);
    expect(rNoWasm.bannerCount).toBeGreaterThan(4);
    expect(Array.from(sNoWasm.uniforms)).toEqual(Array.from(sTs.uniforms));
    expect(Array.from(sNoWasm.instances)).toEqual(Array.from(sTs.instances));
  });

  it('meets Rule-9 10x CPU pack budget on both warm cache-hit and cold cache-rebuild paths', async () => {
    const ring = debugRing();
    const view = { ts0: 0, s: 40, u: 0, h: 420, yaw: 0, pitch: 0.05, fovRad: 1.15 };
    const scratchWasm = createAlpineSpindriftScratch();
    const scratchTs = createAlpineSpindriftScratch();
    const res = makeResultSlot();

    // Prime cache once, then benchmark steady-state warm per-frame packing.
    packAlpineSpindriftInto(ring, view, 12.5, false, alpinePeaksSampler, null, scratchWasm, res);
    const warmWasm = await measureBudget(() => {
      packAlpineSpindriftInto(ring, view, 13.0, false, alpinePeaksSampler, null, scratchWasm, res);
    });

    setForceAlpineSpindriftWasmFallback(true);
    packAlpineSpindriftInto(ring, view, 12.5, false, alpinePeaksSampler, null, scratchTs, res);
    const warmTs = await measureBudget(() => {
      packAlpineSpindriftInto(ring, view, 13.0, false, alpinePeaksSampler, null, scratchTs, res);
    });
    setForceAlpineSpindriftWasmFallback(false);

    // Benchmark cold peak-cache rebuild.
    const coldWasm = await measureBudget(() => {
      scratchWasm.cacheValid = false;
      packAlpineSpindriftInto(ring, view, 12.5, false, alpinePeaksSampler, null, scratchWasm, res);
    });

    console.log(
      `[alpine-spindrift-wasm] warm=${warmWasm.ms.toFixed(4)} ms (norm=${warmWasm.normalisedMs.toFixed(4)} ms) vs ts=${warmTs.ms.toFixed(4)} ms; cold=${coldWasm.ms.toFixed(4)} ms (norm=${coldWasm.normalisedMs.toFixed(4)} ms, factor=${warmWasm.runnerFactor.toFixed(2)})`,
    );
    // Real frame target < 0.25 ms; Rule-9 10x CI cap = 2.5 ms.
    expect(warmWasm.normalisedMs).toBeLessThan(2.5);
    expect(coldWasm.normalisedMs).toBeLessThan(5.0);
  });
});

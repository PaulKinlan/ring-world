// Bitwise 0-ULP parity, WeakMap multi-scratch isolation, contract, fallback, and Rule-9 CPU budget
// tests for the zero-import <= 4,096 B `canyon-swifts` WAT/WASM placement kernel.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { debugRing } from '../../debug/ring.ts';
import { RENDER_WASM_TIER1B_IDLE_MS } from '../../wasm-idle.ts';
import {
  CANYON_SWIFTS_INSTANCE_FLOATS,
  type CanyonSwiftsHeightSampler,
  createCanyonSwiftsScratch,
  packCanyonSwiftsInto,
  packCanyonSwiftsIntoTs,
} from '../placement.ts';
import { resolveWat2Wasm } from './build.ts';
import {
  disposeCanyonSwiftsWasmInstance,
  getCanyonSwiftsWasmBytes,
  getCanyonSwiftsWasmKernel,
  getCanyonSwiftsWasmMemoryBytesForTest,
  resetCanyonSwiftsWasmCacheForTests,
  setCanyonSwiftsWasmFallbackForTest,
} from './index.ts';

const karstCliffSampler: CanyonSwiftsHeightSampler = (_ring, absS, u) => {
  return 60 + 48 * Math.sin(absS * 0.035) * Math.cos(u * 0.035);
};

function assertZeroUlpParity(
  a: Float32Array,
  b: Float32Array,
  floatCount: number,
  label: string,
): void {
  const bitsA = new Uint32Array(a.buffer, a.byteOffset, floatCount);
  const bitsB = new Uint32Array(b.buffer, b.byteOffset, floatCount);
  for (let i = 0; i < floatCount; i++) {
    if (bitsA[i] !== bitsB[i]) {
      throw new Error(
        `Bitwise mismatch (${label}) at index ${i}: ${a[i]} (0x${bitsA[i]?.toString(16)}) vs ${b[i]} (0x${bitsB[i]?.toString(16)})`,
      );
    }
  }
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  setCanyonSwiftsWasmFallbackForTest(false);
  resetCanyonSwiftsWasmCacheForTests();
});

describe('canyon-swifts zero-import WASM placement kernel (#3111)', () => {
  it('enforces <= 4,096 B sync budget, zero imports, static 2-page memory, pure-JS B64 LUT, and build.ts --check', () => {
    const bytes = getCanyonSwiftsWasmBytes();
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.validate(bytes)).toBe(true);

    const mod = new WebAssembly.Module(bytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);

    const dir = dirname(fileURLToPath(import.meta.url));
    const wat = readFileSync(join(dir, 'canyon-swifts-kernel.wat'), 'utf8');
    expect(wat).not.toMatch(/memory\.grow/);

    const indexSrc = readFileSync(join(dir, 'index.ts'), 'utf8');
    expect(indexSrc).toContain('B64_LUT');
    expect(indexSrc).not.toContain('atob(');

    if (resolveWat2Wasm() !== null) {
      const buildOut = execFileSync(
        process.execPath,
        ['--experimental-strip-types', join(dir, 'build.ts'), '--check'],
        { encoding: 'utf8' },
      );
      expect(buildOut).toContain('wasm check passed');
    }
  });

  it('matches packCanyonSwiftsIntoTs with exact 0-ULP bitwise parity across open cliffs, low/high caps, s=0 wrap, and Option B', () => {
    const base = debugRing();
    const canyonRing: RingSpec = {
      ...base,
      seed: 0x0badc0de12345678n,
      generator: 'canyon-rift-v1',
      atmosphere: { ...base.atmosphere, density: 1.0 },
    };
    const oneillOptB: RingSpec = {
      ...base,
      seed: 0xfedcba9876543210n,
      ends: 'caps',
      bands: 6,
      radiusM: 4_000,
      widthM: 32_000,
      circumferenceM: Math.round(2 * Math.PI * 4_000),
      generator: 'oneill-banded-v1',
      atmosphere: { ...base.atmosphere, density: 1.0 },
    };

    const cases: Array<{
      label: string;
      ring: RingSpec;
      absS: number;
      u: number;
      h: number;
      quality: 'low' | 'high';
    }> = [
      { label: 'canyon-high', ring: canyonRing, absS: 1200, u: 0, h: 120, quality: 'high' },
      { label: 'canyon-low-sort', ring: canyonRing, absS: 1212, u: 8, h: 120, quality: 'low' },
      {
        label: 'canyon-wrap-seam',
        ring: canyonRing,
        absS: canyonRing.circumferenceM - 15,
        u: -40,
        h: 120,
        quality: 'high',
      },
      { label: 'oneill-optb', ring: oneillOptB, absS: 900, u: 0, h: 110, quality: 'high' },
    ];

    expect(getCanyonSwiftsWasmKernel()).not.toBeNull();
    const sWasm = createCanyonSwiftsScratch();
    const sTs = createCanyonSwiftsScratch();

    for (const c of cases) {
      const rW = packCanyonSwiftsInto(
        c.ring,
        c.absS,
        c.u,
        c.h,
        c.quality,
        true,
        sWasm,
        karstCliffSampler,
      );
      const rT = packCanyonSwiftsIntoTs(
        c.ring,
        c.absS,
        c.u,
        c.h,
        c.quality,
        true,
        sTs,
        karstCliffSampler,
      );
      expect(rW.skipReason).toBe(rT.skipReason);
      expect(rW.visibleCount).toBe(rT.visibleCount);
      expect(rW.visibleCount).toBeGreaterThan(0);
      assertZeroUlpParity(
        sWasm.packed,
        sTs.packed,
        rW.visibleCount * CANYON_SWIFTS_INSTANCE_FLOATS,
        c.label,
      );
    }
  });

  it('isolates interleaved WeakMap scratch instances and supports clean JS fallback when WebAssembly is absent', () => {
    const ringA: RingSpec = {
      ...debugRing(),
      seed: 0x1111222233334444n,
      generator: 'karst-towers-v1',
    };
    const ringB: RingSpec = {
      ...debugRing(),
      seed: 0x5555666677778888n,
      generator: 'mesa-buttes-v1',
    };
    const sA = createCanyonSwiftsScratch();
    const sB = createCanyonSwiftsScratch();
    const refA = createCanyonSwiftsScratch();
    const refB = createCanyonSwiftsScratch();

    const rRefA = packCanyonSwiftsIntoTs(ringA, 600, 0, 120, 'high', true, refA, karstCliffSampler);
    const rRefB = packCanyonSwiftsIntoTs(
      ringB,
      900,
      20,
      120,
      'high',
      true,
      refB,
      karstCliffSampler,
    );

    // Interleave sA -> sB -> sA on warm frames so WeakMap backing must reload cleanly without cross-leak.
    packCanyonSwiftsInto(ringA, 600, 0, 120, 'high', true, sA, karstCliffSampler);
    packCanyonSwiftsInto(ringB, 900, 20, 120, 'high', true, sB, karstCliffSampler);
    const rA = packCanyonSwiftsInto(ringA, 600, 0, 120, 'high', true, sA, karstCliffSampler);
    const rB = packCanyonSwiftsInto(ringB, 900, 20, 120, 'high', true, sB, karstCliffSampler);

    expect(rA.cacheHit).toBe(true);
    expect(rB.cacheHit).toBe(true);
    expect(rA.visibleCount).toBe(rRefA.visibleCount);
    expect(rB.visibleCount).toBe(rRefB.visibleCount);
    assertZeroUlpParity(
      sA.packed,
      refA.packed,
      rA.visibleCount * CANYON_SWIFTS_INSTANCE_FLOATS,
      'scratch-A',
    );
    assertZeroUlpParity(
      sB.packed,
      refB.packed,
      rB.visibleCount * CANYON_SWIFTS_INSTANCE_FLOATS,
      'scratch-B',
    );

    const prevWasm = globalThis.WebAssembly;
    try {
      resetCanyonSwiftsWasmCacheForTests();
      Object.defineProperty(globalThis, 'WebAssembly', { value: undefined, configurable: true });
      const sFallback = createCanyonSwiftsScratch();
      const rFb = packCanyonSwiftsInto(
        ringA,
        600,
        0,
        120,
        'high',
        true,
        sFallback,
        karstCliffSampler,
      );
      expect(rFb.visibleCount).toBe(rRefA.visibleCount);
      assertZeroUlpParity(
        sFallback.packed,
        refA.packed,
        rFb.visibleCount * CANYON_SWIFTS_INSTANCE_FLOATS,
        'no-wasm',
      );
    } finally {
      Object.defineProperty(globalThis, 'WebAssembly', { value: prevWasm, configurable: true });
      resetCanyonSwiftsWasmCacheForTests();
    }
  });

  it('meets Rule-9 10x warm-frame CPU budget (< 0.15 ms real / < 1.50 ms 10x limit)', async () => {
    const ring: RingSpec = {
      ...debugRing(),
      seed: 0x0badc0de12345678n,
      generator: 'karst-towers-v1',
    };
    const sWasm = createCanyonSwiftsScratch();
    const sTs = createCanyonSwiftsScratch();
    packCanyonSwiftsInto(ring, 1200, 0, 120, 'high', true, sWasm, karstCliffSampler);
    packCanyonSwiftsIntoTs(ring, 1200, 0, 120, 'high', true, sTs, karstCliffSampler);

    const mWasm = await measureBudget(
      () => {
        packCanyonSwiftsInto(ring, 1202, 2, 120, 'high', true, sWasm, karstCliffSampler);
      },
      { warmups: 2, rounds: 5, pauseMs: 5 },
    );
    const mTs = await measureBudget(
      () => {
        packCanyonSwiftsIntoTs(ring, 1202, 2, 120, 'high', true, sTs, karstCliffSampler);
      },
      { warmups: 2, rounds: 5, pauseMs: 5 },
    );
    console.log(
      `[canyon-swifts-wasm] warm pack: wasm=${mWasm.normalisedMs.toFixed(5)} ms (${mWasm.ms.toFixed(5)} raw) vs ts=${mTs.normalisedMs.toFixed(5)} ms (${mTs.ms.toFixed(5)} raw), factor=${mWasm.runnerFactor.toFixed(2)}`,
    );
    // Real budget: 0.15 ms/frame (Rule-9 10x CI cap = 1.50 ms/frame).
    expect(mWasm.normalisedMs).toBeLessThan(1.5);
  });

  it('uses fixed-width SIMD and disposes cached 2-page instance after 2,000 ms idle', () => {
    const wasmDir = dirname(fileURLToPath(import.meta.url));
    const stripped = readFileSync(join(wasmDir, 'canyon-swifts-kernel.wat'), 'utf8').replace(
      /;;.*$/gm,
      '',
    );
    expect(stripped).toMatch(/\bv128\b/);
    expect(stripped).not.toMatch(/\brelaxed_/);
    try {
      const dis = execFileSync('wasm-objdump', ['-d', join(wasmDir, 'canyon-swifts-kernel.wasm')], {
        encoding: 'utf8',
      });
      expect(dis).toMatch(/\b(?:v128|i64x2|f64x2|f32x4|i8x16)\b/);
      expect(dis).not.toMatch(/relaxed/);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
    expect(readFileSync(join(wasmDir, 'index.ts'), 'utf8')).not.toMatch(/\bDate\.now\s*\(/);

    vi.useFakeTimers();
    expect(getCanyonSwiftsWasmMemoryBytesForTest()).toBe(0);
    expect(getCanyonSwiftsWasmKernel()).not.toBeNull();
    expect(getCanyonSwiftsWasmMemoryBytesForTest()).toBe(2 * 65_536);

    const modSpy = vi.spyOn(WebAssembly, 'Module');
    vi.advanceTimersByTime(RENDER_WASM_TIER1B_IDLE_MS - 1);
    expect(getCanyonSwiftsWasmMemoryBytesForTest()).toBe(2 * 65_536);
    vi.advanceTimersByTime(1);
    expect(getCanyonSwiftsWasmMemoryBytesForTest()).toBe(0);

    expect(getCanyonSwiftsWasmKernel()).not.toBeNull();
    expect(getCanyonSwiftsWasmMemoryBytesForTest()).toBe(2 * 65_536);
    expect(modSpy).toHaveBeenCalledTimes(0);

    disposeCanyonSwiftsWasmInstance();
    expect(getCanyonSwiftsWasmMemoryBytesForTest()).toBe(0);
  });
});

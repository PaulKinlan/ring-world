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
  LAGOON_SHAFTS_INSTANCE_FLOATS,
  LAGOON_SHAFTS_MAX_INSTANCES,
  LagoonShaftsCellCache,
  type LagoonShaftsHeightSampler,
  packLagoonShaftsInto,
  packLagoonShaftsIntoTs,
} from '../placement.ts';
import { LAGOON_SHAFTS_KERNEL_WASM_B64 } from './bytes.ts';
import {
  disposeLagoonShaftsWasmInstance,
  getLagoonShaftsWasmBytes,
  getLagoonShaftsWasmKernel,
  getLagoonShaftsWasmMemoryBytesForTest,
  resetLagoonShaftsWasmCacheForTests,
  setLagoonShaftsWasmFallbackForTest,
} from './index.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));

function resolveWat2Wasm(): string | null {
  for (const bin of [
    '/opt/homebrew/bin/wat2wasm',
    '/usr/local/bin/wat2wasm',
    '/usr/bin/wat2wasm',
    'wat2wasm',
  ]) {
    try {
      execFileSync(bin, ['--version'], { stdio: 'ignore' });
      return bin;
    } catch {
      // Probe next location.
    }
  }
  return null;
}

function assertF32BitwiseEqual(a: Float32Array, b: Float32Array, floatCount: number): void {
  const ua = new Uint32Array(a.buffer, a.byteOffset, floatCount);
  const ub = new Uint32Array(b.buffer, b.byteOffset, floatCount);
  for (let i = 0; i < floatCount; i++) {
    expect(ua[i], `f32 bit mismatch at [${i}] (${a[i]} vs ${b[i]})`).toBe(ub[i]);
  }
}

describe('lagoon-shafts zero-import WAT/WASM placement kernel', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    setLagoonShaftsWasmFallbackForTest(false);
    resetLagoonShaftsWasmCacheForTests();
  });

  it('stays <= 4,096 B, has 0 imports, static fixed 3 pages, atob-free decode, and build --check clean', () => {
    const bytes = getLagoonShaftsWasmBytes();
    expect(bytes.byteLength).toBeGreaterThan(256);
    expect(bytes.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.validate(bytes as BufferSource)).toBe(true);

    const mod = new WebAssembly.Module(bytes as BufferSource);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const exportNames = WebAssembly.Module.exports(mod).map((e) => e.name);
    expect(exportNames).toContain('mem');
    expect(exportNames).toContain('prepLagoonCells');
    expect(exportNames).toContain('evalLagoonAnchors');
    expect(exportNames).toContain('packLagoonShafts');

    const inst = new WebAssembly.Instance(mod);
    const mem = inst.exports.mem as WebAssembly.Memory;
    expect(mem.buffer.byteLength).toBe(3 * 65_536);
    expect(() => mem.grow(1)).toThrow();

    const watSrc = readFileSync(join(wasmDir, 'lagoon-shafts-kernel.wat'), 'utf8');
    expect(watSrc).not.toContain('memory.grow');

    const idxSrc = readFileSync(join(wasmDir, 'index.ts'), 'utf8');
    expect(idxSrc).not.toMatch(/\b(atob|Buffer)\b/);
    expect(idxSrc).toContain('B64_LUT');

    const onDisk = readFileSync(join(wasmDir, 'lagoon-shafts-kernel.wasm'));
    const b64Bytes = Buffer.from(LAGOON_SHAFTS_KERNEL_WASM_B64, 'base64');
    expect(Buffer.compare(b64Bytes, onDisk)).toBe(0);
    expect(Buffer.compare(Buffer.from(bytes), onDisk)).toBe(0);

    vi.stubGlobal('atob', undefined);
    resetLagoonShaftsWasmCacheForTests();
    expect(Buffer.compare(Buffer.from(getLagoonShaftsWasmBytes()), onDisk)).toBe(0);
    expect(getLagoonShaftsWasmKernel()).not.toBeNull();

    if (resolveWat2Wasm() !== null) {
      execFileSync(process.execPath, [join(wasmDir, 'build.ts'), '--check'], { stdio: 'pipe' });
    }
  });

  it('matches TS placement at 0-ULP bitwise parity across reefs, seams, O’Neill even/odd strips, NaN heights, and multi-cache switching', () => {
    const base = debugRing();
    const rings: RingSpec[] = [
      { ...base, seed: 506321n, generator: 'coral-atoll-v1' },
      { ...base, seed: 42n, generator: 'oneill-banded-v1', ends: 'caps', bands: 6 },
      { ...base, seed: 99n, generator: 'oneill-banded-v1', ends: 'caps', bands: 3 },
      { ...base, seed: 777n, generator: 'ring-v1' },
      { ...base, seed: 111n, generator: 'desert-dunes-v1' },
    ];
    const sampler: LagoonShaftsHeightSampler = (_r, s, u) => {
      if (Math.floor(s) % 19 === 0) return Number.NaN;
      return -7.0 + Math.sin(s * 0.01) * 6.0 + Math.cos(u * 0.02) * 4.0;
    };

    const wOut = new Float32Array(LAGOON_SHAFTS_MAX_INSTANCES * LAGOON_SHAFTS_INSTANCE_FLOATS);
    const tOut = new Float32Array(LAGOON_SHAFTS_MAX_INSTANCES * LAGOON_SHAFTS_INSTANCE_FLOATS);

    for (const ring of rings) {
      const cW = new LagoonShaftsCellCache();
      const cT = new LagoonShaftsCellCache();
      const camSamples = [
        0,
        ring.circumferenceM - 25,
        ring.circumferenceM * 0.25,
        12345.6789,
        -500,
        ring.circumferenceM * 6 + 150,
      ];
      for (const camS of camSamples) {
        wOut.fill(0);
        tOut.fill(0);
        const rw = packLagoonShaftsInto(wOut, cW, ring, camS, -120, 14, 0.5, 0.9, sampler, true, {
          gridRadius: 10,
        });
        const rt = packLagoonShaftsIntoTs(tOut, cT, ring, camS, -120, 14, 0.5, 0.9, sampler, true, {
          gridRadius: 10,
        });
        expect(rw.skipReason).toBe(rt.skipReason);
        expect(rw.visibleCount).toBe(rt.visibleCount);
        expect(rw.probesThisFrame).toBe(rt.probesThisFrame);
        assertF32BitwiseEqual(wOut, tOut, rw.visibleCount * LAGOON_SHAFTS_INSTANCE_FLOATS);

        expect(cW.anchors.length).toBe(cT.anchors.length);
        for (let i = 0; i < cW.anchors.length; i++) {
          const wa = cW.anchors[i];
          const ta = cT.anchors[i];
          if (!wa || !ta) continue;
          expect(Object.is(wa.absS, ta.absS)).toBe(true);
          expect(Object.is(wa.absU, ta.absU)).toBe(true);
          expect(Object.is(wa.halfWidthM, ta.halfWidthM)).toBe(true);
          expect(Object.is(wa.intensity, ta.intensity)).toBe(true);
        }
      }
    }

    // Multi-cache isolation + WASM cache reset + fallback parity.
    const reef = { ...base, seed: 506321n, generator: 'coral-atoll-v1' };
    const flat: LagoonShaftsHeightSampler = () => -6.5;
    const cacheA = new LagoonShaftsCellCache();
    const cacheB = new LagoonShaftsCellCache();
    const outA = new Float32Array(LAGOON_SHAFTS_MAX_INSTANCES * LAGOON_SHAFTS_INSTANCE_FLOATS);
    const outB = new Float32Array(LAGOON_SHAFTS_MAX_INSTANCES * LAGOON_SHAFTS_INSTANCE_FLOATS);

    packLagoonShaftsInto(outA, cacheA, reef, 1000, 0, 14, 0.5, 0.9, flat);
    packLagoonShaftsInto(outB, cacheB, reef, 50000, 100, 14, 0.5, 0.9, flat);
    resetLagoonShaftsWasmCacheForTests();
    const warmA = packLagoonShaftsInto(outA, cacheA, reef, 1001, 0, 14, 0.5, 0.9, flat);
    expect(warmA.cacheHit).toBe(true);
    expect(warmA.probesThisFrame).toBe(0);

    setLagoonShaftsWasmFallbackForTest(true);
    try {
      expect(getLagoonShaftsWasmKernel()).toBeNull();
      const cacheFb = new LagoonShaftsCellCache();
      packLagoonShaftsInto(tOut, cacheFb, reef, 1001, 0, 14, 0.5, 0.9, flat);
      assertF32BitwiseEqual(outA, tOut, warmA.visibleCount * LAGOON_SHAFTS_INSTANCE_FLOATS);
    } finally {
      setLagoonShaftsWasmFallbackForTest(false);
    }
  });

  it('meets Rule-9 warm and cold placement budgets via measureBudget', async () => {
    const ring: RingSpec = { ...debugRing(), seed: 506321n, generator: 'coral-atoll-v1' };
    const flat: LagoonShaftsHeightSampler = () => -6.5;
    const wOut = new Float32Array(LAGOON_SHAFTS_MAX_INSTANCES * LAGOON_SHAFTS_INSTANCE_FLOATS);
    const tOut = new Float32Array(LAGOON_SHAFTS_MAX_INSTANCES * LAGOON_SHAFTS_INSTANCE_FLOATS);
    const cW = new LagoonShaftsCellCache();
    const cT = new LagoonShaftsCellCache();

    // Warm up once before timing.
    packLagoonShaftsInto(wOut, cW, ring, 10000, 0, 14, 0.5, 0.9, flat);
    packLagoonShaftsIntoTs(tOut, cT, ring, 10000, 0, 14, 0.5, 0.9, flat);

    const warmReps = 512;
    const warmWasm = await measureBudget(
      () => {
        for (let i = 0; i < warmReps; i++) {
          packLagoonShaftsInto(wOut, cW, ring, 10000 + (i & 15) * 0.01, 0, 14, 0.5, 0.9, flat);
        }
      },
      { warmups: 2, rounds: 5, pauseMs: 10 },
    );
    const warmTs = await measureBudget(
      () => {
        for (let i = 0; i < warmReps; i++) {
          packLagoonShaftsIntoTs(tOut, cT, ring, 10000 + (i & 15) * 0.01, 0, 14, 0.5, 0.9, flat);
        }
      },
      { warmups: 2, rounds: 5, pauseMs: 10 },
    );

    const coldReps = 24;
    const coldWasm = await measureBudget(
      () => {
        for (let i = 0; i < coldReps; i++) {
          packLagoonShaftsInto(wOut, cW, ring, 20000 + i * 200, 0, 14, 0.5, 0.9, flat);
        }
      },
      { warmups: 2, rounds: 5, pauseMs: 10 },
    );
    const coldTs = await measureBudget(
      () => {
        for (let i = 0; i < coldReps; i++) {
          packLagoonShaftsIntoTs(tOut, cT, ring, 20000 + i * 200, 0, 14, 0.5, 0.9, flat);
        }
      },
      { warmups: 2, rounds: 5, pauseMs: 10 },
    );

    const warmWasmMs = warmWasm.normalisedMs / warmReps;
    const warmTsMs = warmTs.normalisedMs / warmReps;
    const coldWasmMs = coldWasm.normalisedMs / coldReps;
    const coldTsMs = coldTs.normalisedMs / coldReps;

    console.info(
      `[lagoon-shafts wasm] warm=${(warmWasmMs * 1000).toFixed(2)}us vs ts=${(warmTsMs * 1000).toFixed(2)}us (${(warmTsMs / Math.max(1e-9, warmWasmMs)).toFixed(2)}x); cold=${(coldWasmMs * 1000).toFixed(2)}us vs ts=${(coldTsMs * 1000).toFixed(2)}us (${(coldTsMs / Math.max(1e-9, coldWasmMs)).toFixed(2)}x)`,
    );

    // Real budgets: warm <= 0.1 ms (10x CI cap 1.0 ms), cold <= 0.3 ms (10x CI cap 3.0 ms).
    expect(warmWasmMs).toBeLessThan(1.0);
    expect(coldWasmMs).toBeLessThan(3.0);
  });

  it('uses fixed-width SIMD and disposes cached instance after idle timeout while keeping Module cached', () => {
    const stripped = readFileSync(join(wasmDir, 'lagoon-shafts-kernel.wat'), 'utf8').replace(
      /;;.*$/gm,
      '',
    );
    expect(stripped).toMatch(/\bv128\b/);
    expect(stripped).not.toMatch(/\brelaxed_/);
    try {
      const dis = execFileSync('wasm-objdump', ['-d', join(wasmDir, 'lagoon-shafts-kernel.wasm')], {
        encoding: 'utf8',
      });
      expect(dis).toMatch(/\b(?:v128|i32x4|f64x2|f32x4|i8x16)\b/);
      expect(dis).not.toMatch(/relaxed/);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
    expect(readFileSync(join(wasmDir, 'index.ts'), 'utf8')).not.toMatch(/\bDate\.now\s*\(/);

    vi.useFakeTimers();
    expect(getLagoonShaftsWasmMemoryBytesForTest()).toBe(0);
    expect(getLagoonShaftsWasmKernel()).not.toBeNull();
    expect(getLagoonShaftsWasmMemoryBytesForTest()).toBe(3 * 65_536);

    const modSpy = vi.spyOn(WebAssembly, 'Module');
    vi.advanceTimersByTime(RENDER_WASM_TIER1B_IDLE_MS - 1);
    expect(getLagoonShaftsWasmMemoryBytesForTest()).toBe(3 * 65_536);
    vi.advanceTimersByTime(1);
    expect(getLagoonShaftsWasmMemoryBytesForTest()).toBe(0);

    expect(getLagoonShaftsWasmKernel()).not.toBeNull();
    expect(getLagoonShaftsWasmMemoryBytesForTest()).toBe(3 * 65_536);
    expect(modSpy).toHaveBeenCalledTimes(0);

    disposeLagoonShaftsWasmInstance();
    expect(getLagoonShaftsWasmMemoryBytesForTest()).toBe(0);
  });
});

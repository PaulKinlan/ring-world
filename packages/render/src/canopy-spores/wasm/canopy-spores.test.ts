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
  CANOPY_SPORES_INSTANCE_FLOATS,
  type CanopySporesHeightSampler,
  type CanopySporesViewInput,
  createCanopySporesScratch,
  packCanopySporesInto,
  packCanopySporesIntoTs,
} from '../placement.ts';
import { CANOPY_SPORES_KERNEL_WASM_B64 } from './bytes.ts';
import {
  disposeCanopySporesWasmInstance,
  getCanopySporesWasmBytes,
  getCanopySporesWasmKernel,
  getCanopySporesWasmMemoryBytesForTest,
  resetCanopySporesWasmCacheForTests,
  setCanopySporesWasmFallbackForTest,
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
      // Probe next binary.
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

describe('canopy-spores zero-import WAT/WASM placement kernel', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    setCanopySporesWasmFallbackForTest(false);
    resetCanopySporesWasmCacheForTests();
  });

  it('stays <= 4,096 B, has 0 imports, static fixed 2 pages, B64_LUT decode, and build --check clean', () => {
    const bytes = getCanopySporesWasmBytes();
    expect(bytes.byteLength).toBeGreaterThan(256);
    expect(bytes.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.validate(bytes as BufferSource)).toBe(true);

    const mod = new WebAssembly.Module(bytes as BufferSource);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const exportNames = WebAssembly.Module.exports(mod).map((e) => e.name);
    expect(exportNames).toContain('mem');
    expect(exportNames).toContain('prepCanopyCells');
    expect(exportNames).toContain('evalCanopySpores');
    expect(exportNames).toContain('packCanopySpores');

    const inst = new WebAssembly.Instance(mod);
    const mem = inst.exports.mem as WebAssembly.Memory;
    expect(mem.buffer.byteLength).toBe(2 * 65_536);
    expect(() => mem.grow(1)).toThrow();

    const watSrc = readFileSync(join(wasmDir, 'canopy-spores-kernel.wat'), 'utf8');
    expect(watSrc).not.toContain('memory.grow');

    const idxSrc = readFileSync(join(wasmDir, 'index.ts'), 'utf8');
    expect(idxSrc).not.toMatch(/\b(atob|Buffer)\b/);
    expect(idxSrc).toContain('B64_LUT');

    const onDisk = readFileSync(join(wasmDir, 'canopy-spores-kernel.wasm'));
    const b64Bytes = Buffer.from(CANOPY_SPORES_KERNEL_WASM_B64, 'base64');
    expect(Buffer.compare(b64Bytes, onDisk)).toBe(0);
    expect(Buffer.compare(Buffer.from(bytes), onDisk)).toBe(0);

    vi.stubGlobal('atob', undefined);
    resetCanopySporesWasmCacheForTests();
    expect(Buffer.compare(Buffer.from(getCanopySporesWasmBytes()), onDisk)).toBe(0);
    expect(getCanopySporesWasmKernel()).not.toBeNull();

    if (resolveWat2Wasm() !== null) {
      execFileSync(process.execPath, [join(wasmDir, 'build.ts'), '--check'], { stdio: 'pipe' });
    }
  });

  it('matches TS placement at 0-ULP bitwise parity across woodland/lush/barren/O’Neill even & odd strips, NaNs, and multi-scratch switching', () => {
    const base = debugRing();
    const rings: RingSpec[] = [
      { ...base, seed: 42n, generator: 'cloud-forest-v1' },
      { ...base, seed: 99n, generator: 'ring-v1' },
      { ...base, seed: 123n, generator: 'desert-dunes-v1' },
      {
        ...base,
        seed: 7n,
        generator: 'oneill-banded-v1',
        ends: 'caps',
        bands: 6,
        radiusM: 4_000,
        widthM: 32_000,
        circumferenceM: Math.round(2 * Math.PI * 4_000),
      },
      {
        ...base,
        seed: 8n,
        generator: 'oneill-banded-v1',
        ends: 'caps',
        bands: 3,
        radiusM: 4_000,
        widthM: 32_000,
        circumferenceM: Math.round(2 * Math.PI * 4_000),
      },
    ];
    const sampler: CanopySporesHeightSampler = (_r, ts0, sOff, u) => {
      const ws = ts0 * 64 + sOff;
      if (Math.floor(ws) % 23 === 0) return Number.NaN;
      return 38 + 30 * Math.sin(ws * 0.025) * Math.cos(u * 0.025);
    };

    for (const ring of rings) {
      const sW = createCanopySporesScratch();
      const sT = createCanopySporesScratch();
      for (const camS of [0, ring.circumferenceM - 12, ring.circumferenceM * 0.25, 12345.6789]) {
        for (const qualityHigh of [true, false]) {
          const view: CanopySporesViewInput = {
            ts0: 0,
            s: camS,
            u: -80,
            h: 60,
            yaw: 0.2,
            pitch: 0.1,
            fovRad: 1.0,
          };
          const rw = packCanopySporesInto(
            ring,
            view,
            12.5,
            1920,
            1080,
            true,
            false,
            qualityHigh,
            sampler,
            { sunElevRad: 0.4 },
            sW,
            false,
          );
          const rt = packCanopySporesIntoTs(
            ring,
            view,
            12.5,
            1920,
            1080,
            true,
            false,
            qualityHigh,
            sampler,
            { sunElevRad: 0.4 },
            sT,
            false,
          );
          expect(rw.reason).toBe(rt.reason);
          expect(rw.sporeCount).toBe(rt.sporeCount);
          expect(rw.probes).toBe(rt.probes);
          assertF32BitwiseEqual(sW.uniforms, sT.uniforms, sW.uniforms.length);
          assertF32BitwiseEqual(
            sW.instances,
            sT.instances,
            rw.sporeCount * CANOPY_SPORES_INSTANCE_FLOATS,
          );
        }
      }
    }

    // Multi-scratch isolation + WASM cache reset + fallback transition parity.
    const forest: RingSpec = { ...base, seed: 42n, generator: 'cloud-forest-v1' };
    const flat: CanopySporesHeightSampler = () => 60;
    const scA = createCanopySporesScratch();
    const scB = createCanopySporesScratch();
    const scFb = createCanopySporesScratch();
    const viewA: CanopySporesViewInput = {
      ts0: 0,
      s: 1000,
      u: 0,
      h: 70,
      yaw: 0.1,
      pitch: 0.05,
      fovRad: 1.0,
    };
    const viewB: CanopySporesViewInput = {
      ts0: 0,
      s: 50000,
      u: 100,
      h: 70,
      yaw: 0.1,
      pitch: 0.05,
      fovRad: 1.0,
    };

    packCanopySporesInto(
      forest,
      viewA,
      5,
      1920,
      1080,
      true,
      false,
      true,
      flat,
      { sunElevRad: 0.4 },
      scA,
      false,
    );
    packCanopySporesInto(
      forest,
      viewB,
      5,
      1920,
      1080,
      true,
      false,
      true,
      flat,
      { sunElevRad: 0.4 },
      scB,
      false,
    );
    resetCanopySporesWasmCacheForTests();
    const warmA = packCanopySporesInto(
      forest,
      { ...viewA, s: 1002 },
      6,
      1920,
      1080,
      true,
      false,
      true,
      flat,
      { sunElevRad: 0.4 },
      scA,
      false,
    );
    expect(warmA.cacheHit).toBe(true);
    expect(warmA.probes).toBe(0);

    // Fallback uses dirty object sync cleanly when switched off mid-stream.
    setCanopySporesWasmFallbackForTest(true);
    try {
      expect(getCanopySporesWasmKernel()).toBeNull();
      const warmAFallback = packCanopySporesInto(
        forest,
        { ...viewA, s: 1002 },
        6,
        1920,
        1080,
        true,
        false,
        true,
        flat,
        { sunElevRad: 0.4 },
        scFb,
        false,
      );
      expect(warmAFallback.sporeCount).toBe(warmA.sporeCount);
      assertF32BitwiseEqual(
        scA.instances,
        scFb.instances,
        warmA.sporeCount * CANOPY_SPORES_INSTANCE_FLOATS,
      );
      const warmBOnFallback = packCanopySporesInto(
        forest,
        { ...viewB, s: 50002 },
        6,
        1920,
        1080,
        true,
        false,
        true,
        flat,
        { sunElevRad: 0.4 },
        scB,
        false,
      );
      expect(warmBOnFallback.cacheHit).toBe(true);
      expect(warmBOnFallback.probes).toBe(0);
    } finally {
      setCanopySporesWasmFallbackForTest(false);
    }
  });

  it('matches TS reference at 0-ULP on great 1 AU rings (camS >= 5e11 and seam wrap)', () => {
    const base = debugRing();
    const circ = Math.round(2 * Math.PI * 149_597_870_700);
    const greatRing: RingSpec = {
      ...base,
      radiusM: 149_597_870_700,
      circumferenceM: circ,
      widthM: 400_000,
      seed: 0xdeadbeef12345678n,
      generator: 'cloud-forest-v1',
    } as RingSpec;
    const flat: CanopySporesHeightSampler = () => 60;

    for (const targetS of [500_000_000_000, circ - 25]) {
      const ts0 = Math.floor(targetS / 64);
      const view: CanopySporesViewInput = {
        ts0,
        s: targetS - ts0 * 64,
        u: 2_500,
        h: 72,
        yaw: 0.25,
        pitch: -0.04,
        fovRad: 1.0,
      };
      const scW = createCanopySporesScratch();
      const scT = createCanopySporesScratch();
      const rw = packCanopySporesInto(
        greatRing,
        view,
        15,
        1920,
        1080,
        true,
        false,
        true,
        flat,
        { sunElevRad: 0.45 },
        scW,
        false,
      );
      const rt = packCanopySporesIntoTs(
        greatRing,
        view,
        15,
        1920,
        1080,
        true,
        false,
        true,
        flat,
        { sunElevRad: 0.45 },
        scT,
        false,
      );
      expect(rw.reason).toBe(rt.reason);
      expect(rw.sporeCount).toBe(rt.sporeCount);
      expect(rw.sporeCount).toBeGreaterThan(0);
      expect(rw.probes).toBe(rt.probes);
      assertF32BitwiseEqual(scW.uniforms, scT.uniforms, scW.uniforms.length);
      assertF32BitwiseEqual(
        scW.instances,
        scT.instances,
        rt.sporeCount * CANOPY_SPORES_INSTANCE_FLOATS,
      );

      // Warm tick on same 1 AU sector must also preserve 0-ULP parity.
      const warmView = { ...view, s: view.s + 0.5, yaw: 0.4 };
      const wW = packCanopySporesInto(
        greatRing,
        warmView,
        16,
        1920,
        1080,
        true,
        false,
        true,
        flat,
        { sunElevRad: 0.45 },
        scW,
        false,
      );
      const wT = packCanopySporesIntoTs(
        greatRing,
        warmView,
        16,
        1920,
        1080,
        true,
        false,
        true,
        flat,
        { sunElevRad: 0.45 },
        scT,
        false,
      );
      expect(wW.cacheHit).toBe(true);
      expect(wW.sporeCount).toBe(wT.sporeCount);
      assertF32BitwiseEqual(
        scW.instances,
        scT.instances,
        wT.sporeCount * CANOPY_SPORES_INSTANCE_FLOATS,
      );
    }
  });

  it('meets Rule-9 warm and cold placement budgets via measureBudget', async () => {
    const ring: RingSpec = { ...debugRing(), seed: 42n, generator: 'cloud-forest-v1' };
    const flat: CanopySporesHeightSampler = () => 60;
    const scW = createCanopySporesScratch();
    const scT = createCanopySporesScratch();
    const view0: CanopySporesViewInput = {
      ts0: 0,
      s: 10000,
      u: 0,
      h: 80,
      yaw: 0.2,
      pitch: 0.1,
      fovRad: 1.0,
    };

    packCanopySporesInto(
      ring,
      view0,
      1.0,
      1920,
      1080,
      true,
      false,
      true,
      flat,
      { sunElevRad: 0.4 },
      scW,
      false,
    );
    packCanopySporesIntoTs(
      ring,
      view0,
      1.0,
      1920,
      1080,
      true,
      false,
      true,
      flat,
      { sunElevRad: 0.4 },
      scT,
      false,
    );

    const warmReps = 512;
    const warmWasm = await measureBudget(
      () => {
        for (let i = 0; i < warmReps; i++) {
          packCanopySporesInto(
            ring,
            view0,
            1.0 + i * 0.001,
            1920,
            1080,
            true,
            false,
            true,
            flat,
            { sunElevRad: 0.4 },
            scW,
            false,
          );
        }
      },
      { warmups: 2, rounds: 5, pauseMs: 10 },
    );
    const warmTs = await measureBudget(
      () => {
        for (let i = 0; i < warmReps; i++) {
          packCanopySporesIntoTs(
            ring,
            view0,
            1.0 + i * 0.001,
            1920,
            1080,
            true,
            false,
            true,
            flat,
            { sunElevRad: 0.4 },
            scT,
            false,
          );
        }
      },
      { warmups: 2, rounds: 5, pauseMs: 10 },
    );

    const coldReps = 24;
    const coldWasm = await measureBudget(
      () => {
        for (let i = 0; i < coldReps; i++) {
          packCanopySporesInto(
            ring,
            { ...view0, s: 20000 + i * 200 },
            1.0,
            1920,
            1080,
            true,
            false,
            true,
            flat,
            { sunElevRad: 0.4 },
            scW,
            false,
          );
        }
      },
      { warmups: 2, rounds: 5, pauseMs: 10 },
    );
    const coldTs = await measureBudget(
      () => {
        for (let i = 0; i < coldReps; i++) {
          packCanopySporesIntoTs(
            ring,
            { ...view0, s: 20000 + i * 200 },
            1.0,
            1920,
            1080,
            true,
            false,
            true,
            flat,
            { sunElevRad: 0.4 },
            scT,
            false,
          );
        }
      },
      { warmups: 2, rounds: 5, pauseMs: 10 },
    );

    const warmWasmMs = warmWasm.normalisedMs / warmReps;
    const warmTsMs = warmTs.normalisedMs / warmReps;
    const coldWasmMs = coldWasm.normalisedMs / coldReps;
    const coldTsMs = coldTs.normalisedMs / coldReps;

    console.info(
      `[canopy-spores wasm] warm=${(warmWasmMs * 1000).toFixed(2)}us vs ts=${(warmTsMs * 1000).toFixed(2)}us (${(warmTsMs / Math.max(1e-9, warmWasmMs)).toFixed(2)}x); cold=${(coldWasmMs * 1000).toFixed(2)}us vs ts=${(coldTsMs * 1000).toFixed(2)}us (${(coldTsMs / Math.max(1e-9, coldWasmMs)).toFixed(2)}x)`,
    );

    // Real budgets: warm <= 0.1 ms (10x CI cap 1.0 ms), cold <= 0.3 ms (10x CI cap 3.0 ms).
    expect(warmWasmMs).toBeLessThan(1.0);
    expect(coldWasmMs).toBeLessThan(3.0);
  });

  it('uses fixed-width SIMD and disposes cached instance after idle timeout', () => {
    const stripped = readFileSync(join(wasmDir, 'canopy-spores-kernel.wat'), 'utf8').replace(
      /;;.*$/gm,
      '',
    );
    expect(stripped).toMatch(/\bv128\b/);
    expect(stripped).not.toMatch(/\brelaxed_/);
    expect(readFileSync(join(wasmDir, 'index.ts'), 'utf8')).not.toMatch(/\bDate\.now\s*\(/);
    vi.useFakeTimers();
    expect(getCanopySporesWasmKernel()).not.toBeNull();
    expect(getCanopySporesWasmMemoryBytesForTest()).toBe(2 * 65_536);
    const modSpy = vi.spyOn(WebAssembly, 'Module');
    vi.advanceTimersByTime(RENDER_WASM_TIER1B_IDLE_MS - 1);
    expect(getCanopySporesWasmMemoryBytesForTest()).toBe(2 * 65_536);
    vi.advanceTimersByTime(1);
    expect(getCanopySporesWasmMemoryBytesForTest()).toBe(0);
    expect(getCanopySporesWasmKernel()).not.toBeNull();
    expect(modSpy).toHaveBeenCalledTimes(0);
    disposeCanopySporesWasmInstance();
    expect(getCanopySporesWasmMemoryBytesForTest()).toBe(0);
  });
});

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type RingSpec, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../../debug/ring.ts';
import {
  COASTAL_SURF_INSTANCE_FLOATS,
  type CoastalHeightSampler,
  type CoastalSurfSkipReason,
  createCoastalSurfScratch,
  packCoastalSurfInto,
} from '../placement.ts';
import { COASTAL_SURF_KERNEL_WASM_B64 } from './bytes.ts';
import {
  getCoastalSurfWasmRuntime,
  resetCoastalSurfWasmForTest,
  setCoastalSurfWasmFallbackForTest,
} from './runtime.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));

function makeResult() {
  return {
    skip: true,
    reason: 'uninitialized' as CoastalSurfSkipReason,
    instanceCount: 0,
    anchorCount: 0,
    cacheHit: false,
  };
}

describe('coastal-surf WAT/WASM shoreline & instance kernel (#736)', () => {
  afterEach(() => {
    setCoastalSurfWasmFallbackForTest(false);
    resetCoastalSurfWasmForTest();
  });

  it('keeps committed .wasm <= 4,096 B, zero imports, static 1-page memory, atob-free decode, and build --check clean', () => {
    const wasmBytes = readFileSync(join(wasmDir, 'coastal-surf-kernel.wasm'));
    expect(wasmBytes.byteLength).toBeGreaterThan(256);
    expect(wasmBytes.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.validate(wasmBytes)).toBe(true);

    const mod = new WebAssembly.Module(wasmBytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);

    const rtSrc = readFileSync(join(wasmDir, 'runtime.ts'), 'utf8');
    expect(rtSrc).not.toMatch(/\b(atob|Buffer)\b/);
    expect(rtSrc).toContain('B64_LUT');

    const watSrc = readFileSync(join(wasmDir, 'coastal-surf-kernel.wat'), 'utf8');
    expect(watSrc).not.toContain('memory.grow');

    expect(COASTAL_SURF_KERNEL_WASM_B64.length).toBeGreaterThan(100);
    const rt = getCoastalSurfWasmRuntime();
    expect(rt).not.toBeNull();
    expect(rt?.exports.mem.buffer.byteLength).toBe(65_536);
    expect(() => rt?.exports.mem.grow(1)).toThrow();

    execFileSync(process.execPath, [join(wasmDir, 'build.ts'), '--check'], { stdio: 'pipe' });
  });

  it('matches pure-TS placement 0-ULP bit-for-bit across live coastlines, seams, closed banded cylinders, and custom samplers', () => {
    const baseRing = debugRing();
    const C = baseRing.circumferenceM;

    const bandedCylinder: RingSpec = {
      ...baseRing,
      ends: 'caps',
      bands: 6,
      radiusM: 3_200,
      circumferenceM: 20_480,
      widthM: 32_000,
    };

    const customBeach: CoastalHeightSampler = (_r, _ts0, _s, u) => u * 0.11;
    const mixedNanSampler: CoastalHeightSampler = (_r, _ts0, _s, u) =>
      u > 100 ? Number.NaN : u * 0.35;

    const scenarios: readonly {
      label: string;
      ring: RingSpec;
      s: number;
      u: number;
      h: number;
      timeS: number;
      reducedMotion: boolean;
      sampler?: CoastalHeightSampler;
    }[] = [
      {
        label: 'live-shoreline-warm-miss',
        ring: baseRing,
        s: 37_376,
        u: -12_288,
        h: 45,
        timeS: 12.5,
        reducedMotion: false,
      },
      {
        label: 'live-shoreline-high-alt-fade',
        ring: baseRing,
        s: 37_385,
        u: -12_270,
        h: 760,
        timeS: 99.2,
        reducedMotion: true,
      },
      {
        label: 'seam-wrap-near-zero',
        ring: baseRing,
        s: C - 12,
        u: 0,
        h: 35,
        timeS: 5,
        reducedMotion: false,
        sampler: customBeach,
      },
      {
        label: 'banded-cylinder-window-excl',
        ring: bandedCylinder,
        s: bandedCylinder.circumferenceM * 0.25,
        u: 0,
        h: 40,
        timeS: 4,
        reducedMotion: false,
        sampler: customBeach,
      },
      {
        label: 'banded-cylinder-land-strip',
        ring: bandedCylinder,
        s: bandedCylinder.circumferenceM / 12,
        u: 0,
        h: 40,
        timeS: 4,
        reducedMotion: false,
        sampler: customBeach,
      },
      {
        label: 'partial-nan-cardinals',
        ring: baseRing,
        s: 1200,
        u: 0,
        h: 50,
        timeS: 1,
        reducedMotion: false,
        sampler: mixedNanSampler,
      },
      {
        label: 'dry-world-skip',
        ring: { ...baseRing, oceanFraction: 0 },
        s: 37_376,
        u: -12_288,
        h: 45,
        timeS: 1,
        reducedMotion: false,
      },
      {
        label: 'vacuum-skip',
        ring: { ...baseRing, atmosphere: { ...baseRing.atmosphere, density: 0.01 } },
        s: 37_376,
        u: -12_288,
        h: 45,
        timeS: 1,
        reducedMotion: false,
      },
    ];

    const wasmScratch = createCoastalSurfScratch();
    const tsScratch = createCoastalSurfScratch();
    const wasmRes = makeResult();
    const tsRes = makeResult();

    for (const sc of scenarios) {
      const sWrap = sc.s % sc.ring.circumferenceM;
      const ts0 = Math.floor(sWrap / TILE_BASE_M);
      const localS = sWrap - ts0 * TILE_BASE_M;
      const view = { ts0, s: localS, u: sc.u, h: sc.h, yaw: 0, pitch: -0.2, fovRad: 1.15 };

      setCoastalSurfWasmFallbackForTest(false);
      packCoastalSurfInto(
        sc.ring,
        view,
        sc.timeS,
        sc.reducedMotion,
        sc.sampler,
        null,
        wasmScratch,
        wasmRes,
      );

      setCoastalSurfWasmFallbackForTest(true);
      packCoastalSurfInto(
        sc.ring,
        view,
        sc.timeS,
        sc.reducedMotion,
        sc.sampler,
        null,
        tsScratch,
        tsRes,
      );

      expect(wasmRes).toEqual(tsRes);
      if (!wasmRes.skip) {
        const uWasm = new Uint32Array(
          wasmScratch.instances.buffer,
          wasmScratch.instances.byteOffset,
          wasmRes.instanceCount * COASTAL_SURF_INSTANCE_FLOATS,
        );
        const uTs = new Uint32Array(
          tsScratch.instances.buffer,
          tsScratch.instances.byteOffset,
          tsRes.instanceCount * COASTAL_SURF_INSTANCE_FLOATS,
        );
        for (let k = 0; k < uWasm.length; k++) {
          expect(uWasm[k], `${sc.label} float index ${k}`).toBe(uTs[k]);
        }
        const uniW = new Uint32Array(wasmScratch.uniforms.buffer, wasmScratch.uniforms.byteOffset);
        const uniT = new Uint32Array(tsScratch.uniforms.buffer, tsScratch.uniforms.byteOffset);
        for (let k = 0; k < uniW.length; k++) {
          expect(uniW[k], `${sc.label} uniform ${k}`).toBe(uniT[k]);
        }

        // Repeat same cell -> cacheHit = true path also matches 0-ULP!
        const viewWarm = { ...view, s: localS + 2, u: sc.u + 1 };
        setCoastalSurfWasmFallbackForTest(false);
        packCoastalSurfInto(
          sc.ring,
          viewWarm,
          sc.timeS + 1,
          sc.reducedMotion,
          sc.sampler,
          null,
          wasmScratch,
          wasmRes,
        );
        setCoastalSurfWasmFallbackForTest(true);
        packCoastalSurfInto(
          sc.ring,
          viewWarm,
          sc.timeS + 1,
          sc.reducedMotion,
          sc.sampler,
          null,
          tsScratch,
          tsRes,
        );
        expect(wasmRes).toEqual(tsRes);
        expect(wasmRes.cacheHit).toBe(true);
        for (let k = 0; k < wasmRes.instanceCount * COASTAL_SURF_INSTANCE_FLOATS; k++) {
          expect(uWasm[k], `${sc.label} warm index ${k}`).toBe(uTs[k]);
        }
      }
    }
  });

  it('falls back cleanly when WebAssembly is missing or WebAssembly.Module throws', () => {
    const ring = debugRing();
    const view = {
      ts0: Math.floor(37_376 / TILE_BASE_M),
      s: 37_376 % TILE_BASE_M,
      u: -12_288,
      h: 45,
      yaw: 0,
      pitch: -0.2,
      fovRad: 1.15,
    };

    const g = globalThis as { WebAssembly?: unknown };
    const origWasm = g.WebAssembly;
    try {
      g.WebAssembly = undefined;
      resetCoastalSurfWasmForTest();
      expect(getCoastalSurfWasmRuntime()).toBeNull();
      const s1 = createCoastalSurfScratch();
      const r1 = makeResult();
      packCoastalSurfInto(ring, view, 12, false, undefined, null, s1, r1);
      expect(r1.skip).toBe(false);
      expect(r1.anchorCount).toBeGreaterThan(0);

      g.WebAssembly = {
        Module: () => {
          throw new Error('CSP disabled sync wasm');
        },
        Instance: origWasm,
      };
      resetCoastalSurfWasmForTest();
      expect(getCoastalSurfWasmRuntime()).toBeNull();
      const s2 = createCoastalSurfScratch();
      const r2 = makeResult();
      packCoastalSurfInto(ring, view, 12, false, undefined, null, s2, r2);
      expect(r2.anchorCount).toBe(r1.anchorCount);
    } finally {
      g.WebAssembly = origWasm;
      resetCoastalSurfWasmForTest();
    }
  });

  it('meets Rule-9 warm & cold shoreline probe budgets via @arcward/perfkit measureBudget', async () => {
    const ring = debugRing();
    const shoreS = 37_376;
    const shoreU = -12_288;
    const ts0 = Math.floor(shoreS / TILE_BASE_M);
    const localS = shoreS - ts0 * TILE_BASE_M;
    const viewA = { ts0, s: localS, u: shoreU, h: 45, yaw: 0, pitch: -0.2, fovRad: 1.15 };
    const viewB = { ts0, s: localS, u: shoreU + 48, h: 45, yaw: 0, pitch: -0.2, fovRad: 1.15 };

    const scratchW = createCoastalSurfScratch();
    const scratchT = createCoastalSurfScratch();
    const res = makeResult();

    // Prime caches for warm benchmark
    setCoastalSurfWasmFallbackForTest(false);
    packCoastalSurfInto(ring, viewA, 12, false, undefined, null, scratchW, res);
    setCoastalSurfWasmFallbackForTest(true);
    packCoastalSurfInto(ring, viewA, 12, false, undefined, null, scratchT, res);
    expect(res.anchorCount).toBeGreaterThan(10);

    const WARM_ITERS = 256;
    setCoastalSurfWasmFallbackForTest(false);
    const warmWasm = await measureBudget(
      () => {
        for (let i = 0; i < WARM_ITERS; i++) {
          packCoastalSurfInto(ring, viewA, 12 + i * 0.016, false, undefined, null, scratchW, res);
        }
      },
      { rounds: 8, warmups: 4, pauseMs: 5 },
    );

    setCoastalSurfWasmFallbackForTest(true);
    const warmTs = await measureBudget(
      () => {
        for (let i = 0; i < WARM_ITERS; i++) {
          packCoastalSurfInto(ring, viewA, 12 + i * 0.016, false, undefined, null, scratchT, res);
        }
      },
      { rounds: 8, warmups: 4, pauseMs: 5 },
    );

    const COLD_ITERS = 4;
    let flip = false;
    setCoastalSurfWasmFallbackForTest(false);
    const coldWasm = await measureBudget(
      () => {
        for (let i = 0; i < COLD_ITERS; i++) {
          flip = !flip;
          packCoastalSurfInto(
            ring,
            flip ? viewA : viewB,
            12 + i * 0.016,
            false,
            undefined,
            null,
            scratchW,
            res,
          );
        }
      },
      { rounds: 6, warmups: 3, pauseMs: 5 },
    );

    setCoastalSurfWasmFallbackForTest(true);
    const coldTs = await measureBudget(
      () => {
        for (let i = 0; i < COLD_ITERS; i++) {
          flip = !flip;
          packCoastalSurfInto(
            ring,
            flip ? viewA : viewB,
            12 + i * 0.016,
            false,
            undefined,
            null,
            scratchT,
            res,
          );
        }
      },
      { rounds: 6, warmups: 3, pauseMs: 5 },
    );
    setCoastalSurfWasmFallbackForTest(false);

    const warmWasmMs = warmWasm.normalisedMs / WARM_ITERS;
    const warmTsMs = warmTs.normalisedMs / WARM_ITERS;
    const coldWasmMs = coldWasm.normalisedMs / COLD_ITERS;
    const coldTsMs = coldTs.normalisedMs / COLD_ITERS;

    console.info(
      `[render coastal-surf wasm] warm=${(warmWasmMs * 1e3).toFixed(2)} us vs ts=${(warmTsMs * 1e3).toFixed(2)} us (${(warmTsMs / Math.max(1e-9, warmWasmMs)).toFixed(2)}x); cold=${coldWasmMs.toFixed(4)} ms vs ts=${coldTsMs.toFixed(4)} ms (${(coldTsMs / Math.max(1e-9, coldWasmMs)).toFixed(2)}x)`,
    );

    // Real budgets: warm <= 0.05 ms (10x CI cap = 0.5 ms), cold <= 1.0 ms (10x CI cap = 10 ms).
    expect(warmWasmMs).toBeLessThan(0.5);
    expect(coldWasmMs).toBeLessThan(10.0);
  });
});

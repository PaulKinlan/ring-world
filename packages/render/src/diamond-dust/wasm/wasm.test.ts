import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type RingSpec, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../../debug/ring.ts';
import { syntheticHeightAt } from '../../terrain/synthetic.ts';
import {
  createDiamondDustScratch,
  DIAMOND_DUST_INSTANCE_FLOATS,
  type DiamondDustHeightSampler,
  type DiamondDustPackResult,
  type DiamondDustViewInput,
  packDiamondDustInto,
} from '../placement.ts';
import { DIAMOND_DUST_KERNEL_WASM_B64 } from './bytes.ts';
import {
  getDiamondDustWasmRuntime,
  resetDiamondDustWasmForTest,
  setDiamondDustWasmFallbackForTest,
} from './runtime.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));

function makeResult(): DiamondDustPackResult {
  return {
    skip: true,
    reason: 'uninitialized',
    crystalCount: 0,
    strength: 0,
    snowlineM: 0,
    cacheHit: false,
    probes: 0,
  };
}

function makeView(
  sTotal: number,
  u: number,
  h: number,
  yaw = 0,
  pitch = 0.05,
): DiamondDustViewInput {
  const ts0 = Math.floor(sTotal / TILE_BASE_M);
  return {
    ts0,
    s: sTotal - ts0 * TILE_BASE_M,
    u,
    h,
    yaw,
    pitch,
    fovRad: (60 * Math.PI) / 180,
  };
}

describe('diamond-dust WAT/WASM volume & crystal kernel (#736)', () => {
  afterEach(() => {
    setDiamondDustWasmFallbackForTest(false);
    resetDiamondDustWasmForTest();
  });

  it('keeps committed .wasm <= 4,096 B, zero imports, static 1-page memory, atob-free decode, and build --check clean', () => {
    const wasmBytes = readFileSync(join(wasmDir, 'diamond-dust-kernel.wasm'));
    expect(wasmBytes.byteLength).toBeGreaterThan(256);
    expect(wasmBytes.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.validate(wasmBytes)).toBe(true);

    const mod = new WebAssembly.Module(wasmBytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);

    const rtSrc = readFileSync(join(wasmDir, 'runtime.ts'), 'utf8');
    expect(rtSrc).not.toMatch(/\b(atob|Buffer)\b/);
    expect(rtSrc).toContain('B64_LUT');

    const watSrc = readFileSync(join(wasmDir, 'diamond-dust-kernel.wat'), 'utf8');
    expect(watSrc).not.toContain('memory.grow');

    expect(DIAMOND_DUST_KERNEL_WASM_B64.length).toBeGreaterThan(100);
    const rt = getDiamondDustWasmRuntime();
    expect(rt).not.toBeNull();
    expect(rt?.exports.mem.buffer.byteLength).toBe(65_536);
    expect(() => rt?.exports.mem.grow(1)).toThrow();

    execFileSync(process.execPath, [join(wasmDir, 'build.ts'), '--check'], { stdio: 'pipe' });
  });

  it('matches pure-TS placement 0-ULP bit-for-bit across alpine peaks, seams, closed banded cylinders, and custom samplers', () => {
    const baseRing = debugRing();
    const C = baseRing.circumferenceM;
    const rimU = Math.max(0, baseRing.widthM * 0.47);
    const rimGround = syntheticHeightAt(
      baseRing,
      Math.floor(1200 / TILE_BASE_M),
      1200 % TILE_BASE_M,
      rimU,
    );
    expect(rimGround).toBeGreaterThan(300);

    const bandedCylinder: RingSpec = {
      ...baseRing,
      ends: 'caps',
      bands: 6,
      radiusM: 3_260,
      circumferenceM: 20_480,
      widthM: 8_000,
    };

    const customAlpine: DiamondDustHeightSampler = (_r, _ts0, _s, _u) => 420;
    const partialNanAlpine: DiamondDustHeightSampler = (_r, _ts0, s, _u) =>
      s > 40 ? Number.NaN : 380;
    const daySun = { sunDir: [0.5, 0.2, 0.84] as const, sunVisible: 1 };

    const scenarios: readonly {
      label: string;
      ring: RingSpec;
      s: number;
      u: number;
      h: number;
      yaw?: number;
      pitch?: number;
      timeS: number;
      reducedMotion: boolean;
      sampler?: DiamondDustHeightSampler;
    }[] = [
      {
        label: 'synthetic-rim-alpine-ridge',
        ring: baseRing,
        s: 1_200,
        u: rimU,
        h: rimGround + 22,
        yaw: 0.35,
        pitch: -0.1,
        timeS: 12.5,
        reducedMotion: false,
      },
      {
        label: 'synthetic-seam-wrap',
        ring: baseRing,
        s: C - 8,
        u: rimU,
        h: rimGround + 18,
        yaw: -0.7,
        pitch: 0.15,
        timeS: 99.2,
        reducedMotion: true,
      },
      {
        label: 'synthetic-warm-lowland-skip',
        ring: baseRing,
        s: 37_376,
        u: -12_288,
        h: 45,
        timeS: 10,
        reducedMotion: false,
      },
      {
        label: 'banded-cylinder-window-excl',
        ring: bandedCylinder,
        s: (3 * bandedCylinder.circumferenceM) / 12,
        u: 0,
        h: 432,
        timeS: 12,
        reducedMotion: false,
        sampler: customAlpine,
      },
      {
        label: 'banded-cylinder-land-strip',
        ring: bandedCylinder,
        s: bandedCylinder.circumferenceM / 12,
        u: 0,
        h: 432,
        timeS: 12,
        reducedMotion: false,
        sampler: customAlpine,
      },
      {
        label: 'partial-nan-custom-alpine',
        ring: baseRing,
        s: 1_200,
        u: 0,
        h: 410,
        timeS: 1,
        reducedMotion: false,
        sampler: partialNanAlpine,
      },
    ];

    const wasmScratch = createDiamondDustScratch();
    const tsScratch = createDiamondDustScratch();
    const wasmRes = makeResult();
    const tsRes = makeResult();

    for (const sc of scenarios) {
      const view = makeView(sc.s, sc.u, sc.h, sc.yaw ?? 0, sc.pitch ?? 0.05);

      setDiamondDustWasmFallbackForTest(false);
      packDiamondDustInto(
        wasmScratch,
        sc.ring,
        view,
        sc.timeS,
        sc.reducedMotion,
        sc.sampler,
        daySun,
        wasmRes,
      );

      setDiamondDustWasmFallbackForTest(true);
      packDiamondDustInto(
        tsScratch,
        sc.ring,
        view,
        sc.timeS,
        sc.reducedMotion,
        sc.sampler,
        daySun,
        tsRes,
      );

      expect(wasmRes, sc.label).toEqual(tsRes);
      if (!wasmRes.skip) {
        const uWasm = new Uint32Array(
          wasmScratch.instances.buffer,
          wasmScratch.instances.byteOffset,
          wasmRes.crystalCount * DIAMOND_DUST_INSTANCE_FLOATS,
        );
        const uTs = new Uint32Array(
          tsScratch.instances.buffer,
          tsScratch.instances.byteOffset,
          tsRes.crystalCount * DIAMOND_DUST_INSTANCE_FLOATS,
        );
        for (let k = 0; k < uWasm.length; k++) {
          expect(uWasm[k], `${sc.label} instance float ${k}`).toBe(uTs[k]);
        }
        const uniW = new Uint32Array(wasmScratch.uniforms.buffer, wasmScratch.uniforms.byteOffset);
        const uniT = new Uint32Array(tsScratch.uniforms.buffer, tsScratch.uniforms.byteOffset);
        for (let k = 0; k < uniW.length; k++) {
          expect(uniW[k], `${sc.label} uniform ${k}`).toBe(uniT[k]);
        }

        // Same cell -> cacheHit = true also matches 0-ULP!
        const viewWarm = makeView(sc.s + 3, sc.u + 2, sc.h + 1, sc.yaw ?? 0, sc.pitch ?? 0.05);
        setDiamondDustWasmFallbackForTest(false);
        packDiamondDustInto(
          wasmScratch,
          sc.ring,
          viewWarm,
          sc.timeS + 1.5,
          sc.reducedMotion,
          sc.sampler,
          daySun,
          wasmRes,
        );
        setDiamondDustWasmFallbackForTest(true);
        packDiamondDustInto(
          tsScratch,
          sc.ring,
          viewWarm,
          sc.timeS + 1.5,
          sc.reducedMotion,
          sc.sampler,
          daySun,
          tsRes,
        );
        expect(wasmRes, `${sc.label} warm`).toEqual(tsRes);
        expect(wasmRes.cacheHit).toBe(true);
        for (let k = 0; k < wasmRes.crystalCount * DIAMOND_DUST_INSTANCE_FLOATS; k++) {
          expect(uWasm[k], `${sc.label} warm float ${k}`).toBe(uTs[k]);
        }
      }
    }
  });

  it('falls back cleanly when WebAssembly is missing or WebAssembly.Module throws', () => {
    const ring = debugRing();
    const rimU = Math.max(0, ring.widthM * 0.47);
    const groundH = syntheticHeightAt(
      ring,
      Math.floor(1200 / TILE_BASE_M),
      1200 % TILE_BASE_M,
      rimU,
    );
    const view = makeView(1_200, rimU, groundH + 20);
    const daySun = { sunDir: [0.5, 0.2, 0.84] as const, sunVisible: 1 };

    const g = globalThis as { WebAssembly?: unknown };
    const origWasm = g.WebAssembly;
    try {
      g.WebAssembly = undefined;
      resetDiamondDustWasmForTest();
      expect(getDiamondDustWasmRuntime()).toBeNull();
      const s1 = createDiamondDustScratch();
      const r1 = makeResult();
      packDiamondDustInto(s1, ring, view, 12, false, undefined, daySun, r1);
      expect(r1.skip).toBe(false);
      expect(r1.crystalCount).toBeGreaterThan(80);

      g.WebAssembly = {
        Module: () => {
          throw new Error('CSP disabled sync wasm');
        },
        Instance: origWasm,
      };
      resetDiamondDustWasmForTest();
      expect(getDiamondDustWasmRuntime()).toBeNull();
      const s2 = createDiamondDustScratch();
      const r2 = makeResult();
      packDiamondDustInto(s2, ring, view, 12, false, undefined, daySun, r2);
      expect(r2.crystalCount).toBe(r1.crystalCount);
    } finally {
      g.WebAssembly = origWasm;
      resetDiamondDustWasmForTest();
    }
  });

  it('meets Rule-9 warm & cold alpine diamond-dust budgets via @arcward/perfkit measureBudget', async () => {
    const ring = debugRing();
    const rimU = Math.max(0, ring.widthM * 0.47);
    const groundH = syntheticHeightAt(
      ring,
      Math.floor(1200 / TILE_BASE_M),
      1200 % TILE_BASE_M,
      rimU,
    );
    const viewA = makeView(1_200, rimU, groundH + 20);
    const viewB = makeView(1_216, rimU, groundH + 20);
    const daySun = { sunDir: [0.5, 0.2, 0.84] as const, sunVisible: 1 };

    const scratchW = createDiamondDustScratch();
    const scratchT = createDiamondDustScratch();
    const res = makeResult();

    setDiamondDustWasmFallbackForTest(false);
    packDiamondDustInto(scratchW, ring, viewA, 12, false, undefined, daySun, res);
    setDiamondDustWasmFallbackForTest(true);
    packDiamondDustInto(scratchT, ring, viewA, 12, false, undefined, daySun, res);
    expect(res.crystalCount).toBeGreaterThan(80);

    const WARM_ITERS = 256;
    setDiamondDustWasmFallbackForTest(false);
    const warmWasm = await measureBudget(
      () => {
        for (let i = 0; i < WARM_ITERS; i++) {
          packDiamondDustInto(scratchW, ring, viewA, 12 + i * 0.016, false, undefined, daySun, res);
        }
      },
      { rounds: 8, warmups: 4, pauseMs: 5 },
    );

    setDiamondDustWasmFallbackForTest(true);
    const warmTs = await measureBudget(
      () => {
        for (let i = 0; i < WARM_ITERS; i++) {
          packDiamondDustInto(scratchT, ring, viewA, 12 + i * 0.016, false, undefined, daySun, res);
        }
      },
      { rounds: 8, warmups: 4, pauseMs: 5 },
    );

    const COLD_ITERS = 16;
    let flip = false;
    setDiamondDustWasmFallbackForTest(false);
    const coldWasm = await measureBudget(
      () => {
        for (let i = 0; i < COLD_ITERS; i++) {
          flip = !flip;
          packDiamondDustInto(
            scratchW,
            ring,
            flip ? viewA : viewB,
            12 + i * 0.016,
            false,
            undefined,
            daySun,
            res,
          );
        }
      },
      { rounds: 8, warmups: 4, pauseMs: 5 },
    );

    setDiamondDustWasmFallbackForTest(true);
    const coldTs = await measureBudget(
      () => {
        for (let i = 0; i < COLD_ITERS; i++) {
          flip = !flip;
          packDiamondDustInto(
            scratchT,
            ring,
            flip ? viewA : viewB,
            12 + i * 0.016,
            false,
            undefined,
            daySun,
            res,
          );
        }
      },
      { rounds: 8, warmups: 4, pauseMs: 5 },
    );
    setDiamondDustWasmFallbackForTest(false);

    const warmWasmMs = warmWasm.normalisedMs / WARM_ITERS;
    const warmTsMs = warmTs.normalisedMs / WARM_ITERS;
    const coldWasmMs = coldWasm.normalisedMs / COLD_ITERS;
    const coldTsMs = coldTs.normalisedMs / COLD_ITERS;

    console.info(
      `[render diamond-dust wasm] warm=${(warmWasmMs * 1e3).toFixed(2)} us vs ts=${(warmTsMs * 1e3).toFixed(2)} us (${(warmTsMs / Math.max(1e-9, warmWasmMs)).toFixed(2)}x); cold=${(coldWasmMs * 1e3).toFixed(2)} us vs ts=${(coldTsMs * 1e3).toFixed(2)} us (${(coldTsMs / Math.max(1e-9, coldWasmMs)).toFixed(2)}x)`,
    );

    // Real budgets: warm <= 0.05 ms (10x CI cap = 0.5 ms), cold <= 0.5 ms (10x CI cap = 5.0 ms).
    expect(warmWasmMs).toBeLessThan(0.5);
    expect(coldWasmMs).toBeLessThan(5.0);
  });
});
